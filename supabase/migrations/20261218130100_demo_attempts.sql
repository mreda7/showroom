-- The demo of a visitor without an account: one success per IP in a rolling 24 hours, at most 2
-- requests per IP, and a daily cap on all demos. The IP is kept only as an HMAC (see
-- supabase/functions/demo-preview/client-ip.ts), and the attempts and the files are gone after 24 hours.

create table public.demo_attempts (
  id uuid primary key default gen_random_uuid(),
  ip_hmac text not null check (ip_hmac ~ '^[0-9a-f]{64}$'),
  status text not null default 'processing'
    check (status in ('processing', 'succeeded', 'failed')),
  created_at timestamptz not null default now()
);

create index demo_attempts_ip_hmac_created_at on public.demo_attempts (ip_hmac, created_at);
create index demo_attempts_created_at on public.demo_attempts (created_at);

-- Closed to clients, like vehicle_pack_tasks: only the function demo-preview and the purge use it.
alter table public.demo_attempts enable row level security;

revoke all on public.demo_attempts from anon, authenticated, service_role;
grant select, insert, update, delete on public.demo_attempts to service_role;

-- The demo files, `<attempt id>.jpg`. No policy: only the service role reads and writes them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('demo', 'demo', false, 1048576, array['image/jpeg'])
-- A reset of a hosted database keeps the rows of storage.buckets: replayed, this insert updates the bucket.
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Reserves one attempt of an IP, or raises a machine code: demo_used, demo_in_progress, demo_limit,
-- daily_cap_reached. One global lock keeps the per-IP rules and the cap exact under parallel calls; the
-- function calls no provider, so the lock is short. A `processing` attempt older than 5 minutes counts as
-- a request, never as a success. A cap of 0 turns the demo off; null or negative too.
create function public.reserve_demo_attempt(ip_hmac text, daily_cap integer)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  attempt uuid;
begin
  if reserve_demo_attempt.ip_hmac is null
    or reserve_demo_attempt.ip_hmac !~ '^[0-9a-f]{64}$'
  then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('demo_attempts', 0));

  if exists (
    select from public.demo_attempts a
    where a.ip_hmac = reserve_demo_attempt.ip_hmac
      and a.status = 'succeeded'
      and a.created_at > now() - interval '24 hours'
  ) then
    raise exception 'demo_used';
  end if;

  if exists (
    select from public.demo_attempts a
    where a.ip_hmac = reserve_demo_attempt.ip_hmac
      and a.status = 'processing'
      and a.created_at > now() - interval '5 minutes'
  ) then
    raise exception 'demo_in_progress';
  end if;

  if (
    select count(*) from public.demo_attempts a
    where a.ip_hmac = reserve_demo_attempt.ip_hmac
      and a.created_at > now() - interval '24 hours'
  ) >= 2 then
    raise exception 'demo_limit';
  end if;

  if daily_cap is null or daily_cap < 0 or (
    select count(*) from public.demo_attempts a
    where a.created_at > now() - interval '24 hours'
  ) >= daily_cap then
    raise exception 'daily_cap_reached';
  end if;

  insert into public.demo_attempts (ip_hmac)
  values (reserve_demo_attempt.ip_hmac)
  returning id into attempt;
  return attempt;
end;
$$;

-- Ends an attempt in progress. False if it does not exist or has already ended.
create function public.finish_demo_attempt(attempt uuid, succeeded boolean)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with ended as (
    update public.demo_attempts
    set status = case when finish_demo_attempt.succeeded then 'succeeded' else 'failed' end
    where id = finish_demo_attempt.attempt
      and status = 'processing'
      and finish_demo_attempt.succeeded is not null
    returning 1
  )
  select exists (select from ended);
$$;

-- Deletes the attempts of 24 hours or more, and returns how many.
create function public.purge_demo_attempts()
returns integer
language sql
security invoker
set search_path = ''
as $$
  with deleted as (
    delete from public.demo_attempts
    where created_at <= now() - interval '24 hours'
    returning 1
  )
  select count(*)::integer from deleted;
$$;

-- At most 1000 names of demo files older than `max_age`, the oldest first. raw-uploads-cleanup deletes
-- them through the Storage API: hosted Storage refuses a SQL delete on `storage.objects`.
create function public.demo_files_to_delete(max_age interval)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'demo'
    and o.created_at < now() - max_age
  order by o.created_at
  limit 1000;
$$;

revoke execute on function public.reserve_demo_attempt(text, integer)
  from public, anon, authenticated;
revoke execute on function public.finish_demo_attempt(uuid, boolean)
  from public, anon, authenticated;
revoke execute on function public.purge_demo_attempts() from public, anon, authenticated;
revoke execute on function public.demo_files_to_delete(interval) from public, anon, authenticated;
grant execute on function public.reserve_demo_attempt(text, integer) to service_role;
grant execute on function public.finish_demo_attempt(uuid, boolean) to service_role;
grant execute on function public.purge_demo_attempts() to service_role;
grant execute on function public.demo_files_to_delete(interval) to service_role;

-- Every hour, at minute 23, in SQL only: no call and no secret.
select cron.schedule('purge-demo-attempts', '23 * * * *', 'select public.purge_demo_attempts()');
