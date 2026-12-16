-- The steps of the funnel, counted per campaign. A campaign is the triple utm_source, utm_medium,
-- utm_campaign of the address that brought the visitor: utm_term, utm_content and click identifiers are
-- never kept, as they often hold search text. Nothing is stored on the device: the values travel only
-- in the address. An account keeps the campaign of its creation.

-- The campaign that `input` holds, or null: only the three keys whose value is a string, trimmed and
-- lowered, then kept only when it is 1-64 letters, digits, `.`, `_` or `-`, and starts with a letter
-- or a digit. So no email, no address and no formula of a spreadsheet. Anyone can send these values,
-- so a wrong one is dropped, never refused, and the function never raises. `src/lib/campaign.ts`
-- applies the same rule.
create function public.campaign_of(input jsonb) returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  spaces constant text := E' \t\n\v\f\r  ';
  campaign jsonb := '{}';
  key text;
  value text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    return null;
  end if;
  foreach key in array array['utm_source', 'utm_medium', 'utm_campaign'] loop
    if jsonb_typeof(input -> key) = 'string' then
      value := btrim(input ->> key, spaces);
      -- The length first: the pattern never runs on a long text.
      if char_length(value) between 1 and 64 and value ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' then
        campaign := campaign || jsonb_build_object(key, lower(value));
      end if;
    end if;
  end loop;
  return nullif(campaign, '{}');
exception when others then
  return null;
end;
$$;

revoke execute on function public.campaign_of(jsonb) from public, anon, authenticated;

-- A stored campaign is one that campaign_of() gives back unchanged. The rule is written out here: a
-- check runs as the role that writes, and the clients that update their profile may not execute
-- campaign_of(). Existing rows are null.
alter table public.garage_profiles
  add constraint garage_profiles_utm_check
  check (
    utm is null or (
      jsonb_typeof(utm) = 'object'
      and utm <> '{}'::jsonb
      and utm - array['utm_source', 'utm_medium', 'utm_campaign'] = '{}'::jsonb
      and not jsonb_path_exists(
        utm,
        '$.* ? (@.type() != "string" || !(@ like_regex "^[a-z0-9][a-z0-9._-]{0,63}$"))'
      )
    )
  );

-- The campaign of an email sign-up comes with the metadata, as the name. Same rules as before.
create or replace function public.create_garage_profile() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  spaces constant text := E' \t\n\v\f\r  ';
  name text;
begin
  if jsonb_typeof(new.raw_user_meta_data -> 'garage_name') = 'string' then
    name := btrim(new.raw_user_meta_data ->> 'garage_name', spaces);
    name := nullif(rtrim(left(name, 80), spaces), '');
  end if;

  insert into public.garage_profiles (user_id, garage_name, utm)
  values (new.id, name, public.campaign_of(new.raw_user_meta_data -> 'utm'));
  return new;
end;
$$;

revoke execute on function public.create_garage_profile() from public, anon, authenticated;

-- A first sign-in with Google creates the account before the application can send the campaign: it
-- then sends it with `auth.updateUser({ data: { utm } })`. Only the first value counts, and only for a
-- profile created within the hour: a later sign-in never attributes an account. Never blocks the
-- update of the user.
create function public.set_garage_campaign() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign jsonb := public.campaign_of(new.raw_user_meta_data -> 'utm');
begin
  if campaign is not null then
    update public.garage_profiles
    set utm = campaign
    where user_id = new.id
      and utm is null
      and created_at > now() - interval '1 hour';
  end if;
  return null;
exception when others then
  raise warning 'set_garage_campaign failed: %', sqlstate;
  return null;
end;
$$;

-- A trigger function: nobody calls it.
revoke execute on function public.set_garage_campaign()
  from public, anon, authenticated, service_role;

create trigger set_garage_campaign
  after update of raw_user_meta_data on auth.users
  for each row
  when (new.raw_user_meta_data -> 'utm' is distinct from old.raw_user_meta_data -> 'utm')
  execute function public.set_garage_campaign();

-- One row per step reached. `reference` names the row that caused it (`<name>:<id>`), never an
-- email, so that a step is counted once. `properties` holds the campaign only: never an email, a
-- name, a phone, an IP address or its hash, a Stripe identifier or a payment.
create table public.events (
  id uuid primary key default gen_random_uuid(),
  name text not null check (
    name in (
      'demo_completed',
      'signup_completed',
      'free_pack_generated',
      'checkout_started',
      'pack_purchased',
      'subscription_paid'
    )
  ),
  user_id uuid references auth.users (id) on delete set null,
  reference text not null unique,
  properties jsonb not null default '{}' check (
    properties - 'campaign' = '{}'::jsonb
    and (properties -> 'campaign') is not distinct from public.campaign_of(properties -> 'campaign')
    and pg_column_size(properties) <= 512
  ),
  created_at timestamptz not null default now()
);

create index events_name_created_at on public.events (name, created_at);

-- These steps happen once per account.
create unique index events_once_per_account on public.events (name, user_id)
  where name in ('signup_completed', 'free_pack_generated', 'subscription_paid')
    and user_id is not null;

-- Closed to clients: only the service role reads it, and only definer triggers write it.
alter table public.events enable row level security;

revoke all on public.events from anon, authenticated, service_role;
grant select on public.events to service_role;

-- Events are kept 13 months. Running it again deletes nothing more.
create function public.purge_events() returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.events where created_at < now() - interval '13 months';
$$;

revoke execute on function public.purge_events() from public, anon, authenticated;

-- Once a day, at 03:43 UTC, in SQL only: no call and no secret.
select cron.schedule('purge-events', '43 3 * * *', 'select public.purge_events()');
