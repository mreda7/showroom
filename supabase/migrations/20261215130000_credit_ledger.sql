-- Every credit given or used is one entry. Entries are never changed: a correction is a new entry.
create table public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  -- Null only once the account is deleted: the entry stays, without link to anyone.
  user_id uuid references auth.users (id) on delete set null,
  amount integer not null,
  source text not null check (source in ('trial', 'subscription', 'purchase')),
  reason text not null check (reason in ('grant', 'debit', 'refund')),
  -- Null: never expires.
  expires_at timestamptz,
  -- The event that made the entry, `<kind>:<id>`: a retried event never adds a second entry.
  reference text not null unique,
  -- The vehicles table does not exist yet: its foreign key comes with it, `on delete set null`.
  -- So a debit or a refund may lose its vehicle, and the check does not require it.
  vehicle_id uuid,
  created_at timestamptz not null default now(),
  check (
    (reason = 'grant' and amount > 0 and vehicle_id is null and (source <> 'trial' or amount = 1))
    or (reason = 'debit' and amount = -1)
    or (reason = 'refund' and amount = 1)
  )
);

create index credit_ledger_user_id on public.credit_ledger (user_id);

-- One trial per account. Its reference is random: a deleted account leaves no trace of its id.
create unique index credit_ledger_one_trial on public.credit_ledger (user_id)
  where source = 'trial' and reason = 'grant';

alter table public.credit_ledger enable row level security;

revoke all on public.credit_ledger from anon, authenticated, service_role;
grant select on public.credit_ledger to authenticated;
grant select, insert on public.credit_ledger to service_role;

create policy "users read their credits" on public.credit_ledger
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- Binds every role, the owner included. The only change allowed is the one of a foreign key
-- `on delete set null`: it only empties `user_id` or `vehicle_id`.
create function public.refuse_credit_ledger_change() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and pg_trigger_depth() > 1
    and (new.user_id is null or new.user_id = old.user_id)
    and (new.vehicle_id is null or new.vehicle_id = old.vehicle_id)
    and to_jsonb(new) - 'user_id' - 'vehicle_id' = to_jsonb(old) - 'user_id' - 'vehicle_id'
  then
    return new;
  end if;
  raise exception 'append_only';
end;
$$;

revoke execute on function public.refuse_credit_ledger_change() from public, anon, authenticated;

create trigger refuse_credit_ledger_change
  before update or delete on public.credit_ledger
  for each row execute function public.refuse_credit_ledger_change();

create trigger refuse_credit_ledger_truncate
  before truncate on public.credit_ledger
  for each statement execute function public.refuse_credit_ledger_change();

-- No row means a balance of 0. An entry expires at `expires_at`: equal to now() is expired.
create view public.credit_balances with (security_invoker = on) as
select
  user_id,
  sum(amount)::integer as balance,
  coalesce(sum(amount) filter (where source = 'subscription'), 0)::integer as subscription,
  coalesce(sum(amount) filter (where source = 'trial'), 0)::integer as trial,
  coalesce(sum(amount) filter (where source = 'purchase'), 0)::integer as purchase
from public.credit_ledger
where user_id is not null and (expires_at is null or expires_at > now())
group by user_id;

revoke all on public.credit_balances from anon, authenticated, service_role;
grant select on public.credit_balances to authenticated, service_role;

-- The emails that already had a trial, as a SHA-256 of `canonical_email`: an account deleted and
-- created again gets no second trial. No user_id, so it outlives the account.
create table public.trial_claims (
  email_hash text primary key,
  created_at timestamptz not null default now()
);

alter table public.trial_claims enable row level security;

revoke all on public.trial_claims from anon, authenticated, service_role;
grant select on public.trial_claims to service_role;

-- One address per mailbox: case, spaces, `+tag`, and the dots and `googlemail.com` of Gmail.
-- Null when the part before or after the last `@` is empty.
create function public.canonical_email(email text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when local <> '' and domain <> '' then local || '@' || domain end
  from (
    select
      case
        when domain = 'gmail.com' then replace(split_part(local, '+', 1), '.', '')
        else split_part(local, '+', 1)
      end as local,
      domain
    from (
      select
        substring(address from '^(.*)@') as local,
        case rtrim(substring(address from '@([^@]*)$'), '.')
          when 'googlemail.com' then 'gmail.com'
          else rtrim(substring(address from '@([^@]*)$'), '.')
        end as domain
      from (select lower(btrim(email, E' \t\n\v\f\r')) as address) as trimmed
    ) as parts
  ) as canonical
$$;

revoke execute on function public.canonical_email(text) from public, anon, authenticated;

-- An error here blocks the sign-up or the confirmation (see create_garage_profile()): it never
-- raises. The claim of the email comes first, so that two aliases confirmed at once give one trial.
create function public.grant_trial_credit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed text;
begin
  if new.email_confirmed_at is null or new.email is null
    or exists (
      select from public.credit_ledger
      where user_id = new.id and source = 'trial' and reason = 'grant'
    )
  then
    return null;
  end if;

  insert into public.trial_claims (email_hash)
  values (encode(sha256(convert_to(
    coalesce(public.canonical_email(new.email), lower(btrim(new.email, E' \t\n\v\f\r'))), 'UTF8'
  )), 'hex'))
  on conflict do nothing
  returning email_hash into claimed;

  if claimed is not null then
    insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values (new.id, 1, 'trial', 'grant', 'trial:' || gen_random_uuid())
    on conflict do nothing;
  end if;
  return null;
exception when others then
  -- The state only: never the address.
  raise warning 'grant_trial_credit failed: %', sqlstate;
  return null;
end;
$$;

revoke execute on function public.grant_trial_credit() from public, anon, authenticated;

create trigger grant_trial_credit
  after insert or update of email_confirmed_at on auth.users
  for each row execute function public.grant_trial_credit();

-- Backfill: the users verified before the trigger.
-- One trial per mailbox: the account verified first, and only for the emails claimed here.
with verified as (
  select distinct on (email_hash) id, email_hash
  from (
    select id, email_confirmed_at, encode(sha256(convert_to(
      coalesce(public.canonical_email(email), lower(btrim(email, E' \t\n\v\f\r'))), 'UTF8'
    )), 'hex') as email_hash
    from auth.users
    where email_confirmed_at is not null and email is not null
  ) as hashed
  order by email_hash, email_confirmed_at, id
),
claimed as (
  insert into public.trial_claims (email_hash)
  select email_hash from verified
  on conflict do nothing
  returning email_hash
)
insert into public.credit_ledger (user_id, amount, source, reason, reference)
select verified.id, 1, 'trial', 'grant', 'trial:' || gen_random_uuid()
from verified join claimed using (email_hash)
on conflict do nothing;
