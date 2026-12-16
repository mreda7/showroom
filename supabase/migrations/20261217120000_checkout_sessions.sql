-- The Stripe Checkout sessions that the function `checkout` created, so that a garage buys Discovery
-- once and parallel requests create one session. IDs only: Stripe keeps the billing details. The
-- credits are copied from the Stripe Price when the session is created; the webhook grants from here.
create table public.checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  offer text not null check (offer in ('discovery', 'starter', 'pro')),
  credits integer not null check (credits > 0),
  -- Null while `creating`: the session is created after the row, with the row as idempotency key.
  stripe_session_id text unique,
  status text not null default 'creating'
    check (status in ('creating', 'open', 'complete', 'expired', 'failed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  check (status not in ('open', 'complete') or stripe_session_id is not null)
);

-- One session in progress per user and offer.
create unique index checkout_sessions_active
  on public.checkout_sessions (user_id, offer) where status in ('creating', 'open');
-- The rate limit counts the sessions of the last hour.
create index checkout_sessions_user_created on public.checkout_sessions (user_id, created_at);

-- Only the functions read and write it: no policy for the clients.
alter table public.checkout_sessions enable row level security;

revoke all on public.checkout_sessions from anon, authenticated, service_role;
grant select, insert, update, delete on public.checkout_sessions to service_role;

-- Returns the open session of the offer (`open`), or reserves a new `creating` row. Raises
-- `already_bought` when Discovery is complete, `checkout_busy` while another request creates the
-- session, and `rate_limited` past 10 sessions in the last hour. A row still `creating` after 60
-- seconds is expired. The requests of one user wait for each other.
create function public.reserve_checkout(owner uuid, offer text, credits integer)
returns table (id uuid, status text, stripe_session_id text)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  wanted constant text := reserve_checkout.offer;
  amount constant integer := reserve_checkout.credits;
  active public.checkout_sessions;
begin
  if owner is null or wanted is null or amount is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('checkout_sessions:' || owner::text, 0));

  if wanted = 'discovery' and exists (
    select from public.checkout_sessions c
    where c.user_id = owner and c.offer = 'discovery' and c.status = 'complete'
  ) then
    raise exception 'already_bought';
  end if;

  select * into active from public.checkout_sessions c
  where c.user_id = owner and c.offer = wanted and c.status in ('creating', 'open');
  if found then
    if active.status = 'open' then
      return query select active.id, active.status, active.stripe_session_id;
      return;
    end if;
    if active.created_at > now() - interval '60 seconds' then
      raise exception 'checkout_busy';
    end if;
    update public.checkout_sessions c set status = 'expired' where c.id = active.id;
  end if;

  if (
    select count(*) from public.checkout_sessions c
    where c.user_id = owner and c.created_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'rate_limited';
  end if;

  insert into public.checkout_sessions (user_id, offer, credits)
  values (owner, wanted, amount)
  returning * into active;
  return query select active.id, active.status, active.stripe_session_id;
end;
$$;

revoke execute on function public.reserve_checkout(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.reserve_checkout(uuid, text, integer) to service_role;
