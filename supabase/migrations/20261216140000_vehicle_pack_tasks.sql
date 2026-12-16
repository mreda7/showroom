-- The job runner of a vehicle pack. Each photo and the listing is one task, run by one call to the Edge
-- Function vehicle-pack-task. The pack is all or nothing: the last task completes it, the first failed
-- task fails it and refunds its credit. A pack still processing after 5 minutes is failed by the sweep.

create table public.vehicle_pack_tasks (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles (id) on delete cascade,
  kind text not null check (kind in ('photo', 'listing')),
  -- The index of the photo in `vehicles.original_photos`; null for the listing.
  position integer check ((kind = 'photo') = (position is not null)),
  -- A name in raw-uploads; null for the listing.
  source_path text,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  -- A name in showroom-outputs.
  output_path text,
  ad_copy jsonb,
  usage jsonb not null default '{}',
  started_at timestamptz,
  finished_at timestamptz,
  unique nulls not distinct (vehicle_id, kind, position)
);

-- Closed to clients, like trial_claims: only the worker and the database read it.
alter table public.vehicle_pack_tasks enable row level security;

revoke all on public.vehicle_pack_tasks from anon, authenticated, service_role;
grant select, insert, update on public.vehicle_pack_tasks to service_role;

-- In the transaction of start_vehicle_pack: the tasks of the new vehicle, and one call to the worker for
-- each, with the URL and the secret of Vault. pg_net sends them after the commit only, so a debit that
-- raises leaves no task and no call. Without Vault, the tasks wait for the sweep.
-- Reads Vault: security definer, for the trigger only.
create function public.dispatch_vehicle_pack_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  worker_url text;
  worker_secret text;
  task uuid;
begin
  insert into public.vehicle_pack_tasks (vehicle_id, kind, position, source_path)
  select new.id, 'photo', photo.number - 1, photo.path
  from unnest(new.original_photos) with ordinality as photo (path, number);
  insert into public.vehicle_pack_tasks (vehicle_id, kind) values (new.id, 'listing');

  select decrypted_secret into worker_url
  from vault.decrypted_secrets where name = 'vehicle_pack_worker_url';
  select decrypted_secret into worker_secret
  from vault.decrypted_secrets where name = 'vehicle_pack_worker_secret';
  if coalesce(worker_url, '') = '' or coalesce(worker_secret, '') = '' then
    return null;
  end if;

  for task in
    select t.id from public.vehicle_pack_tasks t where t.vehicle_id = new.id
  loop
    perform net.http_post(
      url := worker_url,
      body := jsonb_build_object('taskId', task),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || worker_secret
      ),
      -- The worker answers once the task is claimed; the work runs after the answer.
      timeout_milliseconds := 30000
    );
  end loop;
  return null;
end;
$$;

-- A trigger function: nobody calls it.
revoke execute on function public.dispatch_vehicle_pack_tasks()
  from public, anon, authenticated, service_role;

create trigger dispatch_vehicle_pack_tasks
  after insert on public.vehicles
  for each row
  when (new.status = 'processing')
  execute function public.dispatch_vehicle_pack_tasks();

-- A completed or failed vehicle keeps its status: a late result never turns a refunded pack into a
-- success.
create function public.keep_final_vehicle_status()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status <> 'processing' and new.status is distinct from old.status then
    raise exception 'final_status' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.keep_final_vehicle_status() from public, anon, authenticated;

create trigger keep_final_vehicle_status
  before update of status on public.vehicles
  for each row
  execute function public.keep_final_vehicle_status();

-- Moves a pending task to running and returns what the worker needs, read from the database only.
-- Nothing when the task is not pending, or when its pack already ended.
create function public.claim_vehicle_task(task uuid)
returns table (
  id uuid,
  vehicle_id uuid,
  user_id uuid,
  kind text,
  "position" integer,
  source_path text,
  title text,
  specs jsonb,
  showroom_preset text,
  mask_plate boolean,
  garage_name text
)
language sql
volatile
security invoker
set search_path = ''
as $$
  update public.vehicle_pack_tasks t
  set status = 'running', started_at = now()
  from public.vehicles v
  where t.id = task and t.status = 'pending' and v.id = t.vehicle_id and v.status = 'processing'
  returning t.id, v.id, v.user_id, t.kind, t.position, t.source_path, v.title, v.specs,
    v.showroom_preset, v.mask_plate,
    (select g.garage_name from public.garage_profiles g where g.user_id = v.user_id);
$$;

-- Records the result of a running task, under the lock of its vehicle, and returns:
-- `ignored` (task not running, or pack already ended), `waiting` (other tasks left), `completed`, or
-- `failed` (this failure failed the pack and refunded it).
create function public.complete_vehicle_task(
  task uuid,
  succeeded boolean,
  output_path text,
  ad_copy jsonb,
  usage jsonb,
  attempts integer
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target uuid;
  pack_status text;
begin
  select t.vehicle_id into target from public.vehicle_pack_tasks t where t.id = task;
  if not found then
    return 'ignored';
  end if;
  -- One result at a time for a vehicle, and never while the sweep changes it.
  select v.status into pack_status from public.vehicles v where v.id = target for update;

  update public.vehicle_pack_tasks t
  set status = case when succeeded then 'done' else 'failed' end,
    output_path = complete_vehicle_task.output_path,
    ad_copy = complete_vehicle_task.ad_copy,
    usage = coalesce(complete_vehicle_task.usage, '{}'),
    attempts = complete_vehicle_task.attempts,
    finished_at = now()
  where t.id = task and t.status = 'running';
  if not found or pack_status <> 'processing' then
    return 'ignored';
  end if;

  if not succeeded then
    update public.vehicles v set status = 'failed' where v.id = target and v.status = 'processing';
    if found then
      perform public.refund_credit(target);
    end if;
    return 'failed';
  end if;

  if exists (
    select 1 from public.vehicle_pack_tasks t where t.vehicle_id = target and t.status <> 'done'
  ) then
    return 'waiting';
  end if;

  update public.vehicles v
  set status = 'completed',
    generated_photos = array(
      select t.output_path from public.vehicle_pack_tasks t
      where t.vehicle_id = target and t.kind = 'photo'
      order by t.position
    ),
    ad_copy = (
      select t.ad_copy from public.vehicle_pack_tasks t
      where t.vehicle_id = target and t.kind = 'listing'
    ),
    photos_expire_at = now() + interval '60 days'
  where v.id = target and v.status = 'processing';
  return 'completed';
end;
$$;

-- Fails and refunds the packs processing for 5 minutes or more, and returns how many. A vehicle that
-- the database owner inserted without a debit is failed without a refund.
create function public.fail_stuck_vehicle_packs()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  stuck uuid;
  failed_count integer := 0;
begin
  for stuck in
    update public.vehicles v
    set status = 'failed'
    where v.status = 'processing' and v.created_at <= now() - interval '5 minutes'
    returning v.id
  loop
    if exists (select 1 from public.credit_ledger l where l.reference = 'debit:' || stuck) then
      perform public.refund_credit(stuck);
    end if;
    failed_count := failed_count + 1;
  end loop;
  return failed_count;
end;
$$;

revoke execute on function public.claim_vehicle_task(uuid) from public, anon, authenticated;
revoke execute on function public.complete_vehicle_task(uuid, boolean, text, jsonb, jsonb, integer)
  from public, anon, authenticated;
revoke execute on function public.fail_stuck_vehicle_packs() from public, anon, authenticated;
grant execute on function public.claim_vehicle_task(uuid) to service_role;
grant execute on function public.complete_vehicle_task(uuid, boolean, text, jsonb, jsonb, integer)
  to service_role;
grant execute on function public.fail_stuck_vehicle_packs() to service_role;

-- Every minute, in SQL only: no call and no secret. A pack fails between 5 and 6 minutes.
select cron.schedule('fail-stuck-vehicle-packs', '* * * * *', 'select public.fail_stuck_vehicle_packs()');
