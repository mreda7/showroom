-- The Stripe subscriptions of the users, as the function `stripe-webhook` last read them from Stripe.
-- IDs and state only: Stripe keeps the billing details, the invoices and their documents.
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  stripe_subscription_id text not null unique
    check (char_length(stripe_subscription_id) between 1 and 255),
  plan text not null check (plan in ('starter', 'pro')),
  -- https://docs.stripe.com/api/subscriptions/object#subscription_object-status, checked 2026-12-16.
  status text not null check (status in (
    'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid',
    'paused'
  )),
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  -- When the state was read from Stripe: an older read never replaces a newer one.
  synced_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index subscriptions_user_id on public.subscriptions (user_id);

alter table public.subscriptions enable row level security;

revoke all on public.subscriptions from anon, authenticated, service_role;
-- The client reads its plan, never the Stripe id.
grant select (user_id, plan, status, current_period_end, cancel_at_period_end, created_at)
  on public.subscriptions to authenticated;
grant select, insert, update on public.subscriptions to service_role;

create policy "users read their subscriptions" on public.subscriptions
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- Stores the state of a subscription read from Stripe at `synced_at`, unless a later read is stored.
-- An ended subscription (`canceled`, `incomplete_expired`) never becomes non-ended again. Raises
-- `invalid_argument` when the subscription belongs to another user. Called by `stripe-webhook`.
create function public.sync_subscription(
  owner uuid,
  subscription text,
  plan text,
  status text,
  period_end timestamptz,
  cancel_at_period_end boolean,
  synced_at timestamptz
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_variable
declare
  stored public.subscriptions;
  ended constant text[] := array['canceled', 'incomplete_expired'];
begin
  if owner is null or subscription is null or plan is null or status is null
    or period_end is null or cancel_at_period_end is null or synced_at is null
  then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  -- The lock of debit_credit: the writes of one user wait for each other.
  perform pg_advisory_xact_lock(hashtextextended('credit_ledger:' || owner::text, 0));

  insert into public.subscriptions as s (
    user_id, stripe_subscription_id, plan, status, current_period_end, cancel_at_period_end,
    synced_at
  )
  values (owner, subscription, plan, status, period_end, cancel_at_period_end, synced_at)
  on conflict (stripe_subscription_id) do nothing;
  if found then
    return;
  end if;

  select * into stored from public.subscriptions s
  where s.stripe_subscription_id = subscription
  for update;
  if stored.user_id <> owner then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;
  if stored.synced_at >= synced_at
    or (stored.status = any (ended) and not status = any (ended))
  then
    return;
  end if;

  update public.subscriptions s set
    plan = sync_subscription.plan,
    status = sync_subscription.status,
    current_period_end = period_end,
    cancel_at_period_end = sync_subscription.cancel_at_period_end,
    synced_at = sync_subscription.synced_at,
    updated_at = now()
  where s.id = stored.id;
end;
$$;

revoke execute on function public.sync_subscription(
  uuid, text, text, text, timestamptz, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.sync_subscription(
  uuid, text, text, text, timestamptz, boolean, timestamptz
) to service_role;

-- Grants the credits of a paid subscription invoice once, until `expires`, the end of the paid
-- period: its reference is `invoice:<invoice id>`. Returns the entry, new or existing. Raises
-- `invalid_argument` when the entry belongs to another user. Called by `stripe-webhook`.
create function public.grant_invoice(owner uuid, invoice text, credits integer, expires timestamptz)
returns public.credit_ledger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  entry public.credit_ledger;
begin
  if owner is null or invoice is null or credits is null or credits not between 1 and 1000
    or expires is null
  then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  -- The lock of debit_credit: the entries of one user wait for each other.
  perform pg_advisory_xact_lock(hashtextextended('credit_ledger:' || owner::text, 0));

  insert into public.credit_ledger (user_id, amount, source, reason, expires_at, reference)
  values (owner, credits, 'subscription', 'grant', expires, 'invoice:' || invoice)
  on conflict (reference) do nothing
  returning * into entry;
  if found then
    return entry;
  end if;

  select * into entry from public.credit_ledger l where l.reference = 'invoice:' || invoice;
  if entry.user_id is distinct from owner then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;
  return entry;
end;
$$;

revoke execute on function public.grant_invoice(uuid, text, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.grant_invoice(uuid, text, integer, timestamptz) to service_role;
