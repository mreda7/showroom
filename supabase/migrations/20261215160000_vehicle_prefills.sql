-- One pre-fill attempt per draft: the first photo is analysed once, and every attempt counts in the
-- daily quota, whatever its outcome. The draft is the client UUID of the photo folder, later the
-- idempotency key of the vehicle. Body style and color wait here for the listing.
create table public.vehicle_prefills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  draft_id uuid not null,
  status text not null
    check (status in ('pending', 'succeeded', 'failed', 'timed_out', 'unavailable')),
  make_model text,
  body_style text,
  color text,
  created_at timestamptz not null default now(),
  unique (user_id, draft_id)
);

create index vehicle_prefills_user_created on public.vehicle_prefills (user_id, created_at);

-- Only the function prefill-vehicle reads and writes it: no policy for the clients.
alter table public.vehicle_prefills enable row level security;

revoke all on public.vehicle_prefills from anon, authenticated, service_role;
-- Delete: a reservation whose photo does not exist is released.
grant select, insert, update, delete on public.vehicle_prefills to service_role;

-- Returns the attempt of the draft if there is one (`created` false), else reserves a `pending` one.
-- Raises `quota_exceeded` when the owner made 20 attempts in the last 24 hours. The attempts of one
-- user wait for each other, so that parallel calls cannot pass the quota together.
create function public.reserve_prefill(owner uuid, draft uuid)
returns table (status text, make_model text, created boolean)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  attempt public.vehicle_prefills;
begin
  if owner is null or draft is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('vehicle_prefills:' || owner::text, 0));

  select * into attempt from public.vehicle_prefills p where p.user_id = owner and p.draft_id = draft;
  if found then
    return query select attempt.status, attempt.make_model, false;
    return;
  end if;

  if (
    select count(*) from public.vehicle_prefills p
    where p.user_id = owner and p.created_at > now() - interval '24 hours'
  ) >= 20 then
    raise exception 'quota_exceeded';
  end if;

  insert into public.vehicle_prefills (user_id, draft_id, status)
  values (owner, draft, 'pending')
  returning * into attempt;
  return query select attempt.status, attempt.make_model, true;
end;
$$;

revoke execute on function public.reserve_prefill(uuid, uuid) from public, anon, authenticated;
grant execute on function public.reserve_prefill(uuid, uuid) to service_role;
