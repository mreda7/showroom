-- A vehicle is one generation: its details, its photos, then its outputs. Only the function
-- generate-vehicle-pack creates it, and only the job runner changes it: the client reads its own rows.
create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The draft for a first generation: the same key returns the same vehicle.
  idempotency_key uuid not null,
  title text check (char_length(title) <= 80),
  specs jsonb not null check (
    jsonb_typeof(specs) = 'object'
    and specs - array['year', 'mileage', 'fuel_gearbox', 'price', 'notes'] = '{}'::jsonb
  ),
  showroom_preset text not null default 'modern_showroom'
    check (showroom_preset in ('modern_showroom', 'bright_studio', 'clean_outdoor')),
  mask_plate boolean not null default true,
  -- Names in raw-uploads, in the order of the user.
  original_photos text[] not null check (cardinality(original_photos) between 1 and 6),
  -- Names in showroom-outputs.
  generated_photos text[] not null default '{}',
  -- { title, hook, bullets, call_to_action }
  ad_copy jsonb,
  status text not null default 'processing' check (status in ('processing', 'completed', 'failed')),
  photos_expire_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create index vehicles_user_created on public.vehicles (user_id, created_at);

alter table public.vehicles enable row level security;

revoke all on public.vehicles from anon, authenticated, service_role;
grant select on public.vehicles to authenticated;
grant select, insert, update on public.vehicles to service_role;

-- No insert, update or delete policy: the status and the outputs come from the server only.
create policy "users read their vehicles" on public.vehicles
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- Planned in credit_ledger: deleting a vehicle keeps its entries, without the link.
alter table public.credit_ledger
  add constraint credit_ledger_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete set null;

-- Creates the vehicle in `processing` and debits its credit in one transaction: if the debit raises
-- (`no_credit`, `photo_limit`, ...), the vehicle does not exist. The same owner and key return the
-- existing vehicle, without a new debit.
create function public.start_vehicle_pack(
  owner_id uuid,
  key uuid,
  title text,
  specs jsonb,
  preset text,
  mask boolean,
  photos text[]
)
returns public.vehicles
language plpgsql
security invoker
set search_path = ''
as $$
declare
  vehicle public.vehicles;
begin
  insert into public.vehicles
    (user_id, idempotency_key, title, specs, showroom_preset, mask_plate, original_photos)
  values (owner_id, key, title, specs, preset, mask, photos)
  on conflict (user_id, idempotency_key) do nothing
  returning * into vehicle;

  if not found then
    -- A parallel call with the same key waited for the first one to commit: this reads its row.
    select * into vehicle from public.vehicles v
    where v.user_id = owner_id and v.idempotency_key = key;
    return vehicle;
  end if;

  perform public.debit_credit(owner_id, vehicle.id, cardinality(photos));
  return vehicle;
end;
$$;

revoke execute on function public.start_vehicle_pack(uuid, uuid, text, jsonb, text, boolean, text[])
  from public, anon, authenticated;
grant execute on function public.start_vehicle_pack(uuid, uuid, text, jsonb, text, boolean, text[])
  to service_role;

-- True when the URL and the secret of the worker are in Vault: without them a pack would wait for
-- nothing, so the function refuses before any debit. Reads Vault: for the function only.
create function public.vehicle_pack_worker_configured()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct name) = 2
  from vault.decrypted_secrets
  where name in ('vehicle_pack_worker_url', 'vehicle_pack_worker_secret')
    and coalesce(decrypted_secret, '') <> '';
$$;

revoke execute on function public.vehicle_pack_worker_configured() from public, anon, authenticated;
grant execute on function public.vehicle_pack_worker_configured() to service_role;

-- The uploads of a vehicle stay while it is processing or completed, and 24 hours after a failure, so
-- that the user can retry.
create or replace function public.raw_upload_paths_in_use()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select unnest(v.original_photos)
  from public.vehicles v
  where v.status in ('processing', 'completed')
    or (v.status = 'failed' and v.created_at > now() - interval '24 hours');
$$;

-- The outputs, at `<user id>/<vehicle id>/<position>.jpg`. Only the service role writes them. The
-- client reads them once the vehicle is completed: nothing of an unfinished or failed pack.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('showroom-outputs', 'showroom-outputs', false, 10485760, array['image/jpeg'])
-- A reset of a hosted database keeps the rows of storage.buckets: replayed, this insert updates the bucket.
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "users read the outputs of their completed vehicles" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'showroom-outputs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.vehicles v
      where v.user_id = (select auth.uid())
        and v.id::text = (storage.foldername(name))[2]
        and v.status = 'completed'
    )
  );
