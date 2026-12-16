-- The listing task also reads the phone of the owner, and the body style and color of the pre-fill of
-- its draft (the second segment of the first photo). A photo task never reads them. The return type
-- changes, so the function is created again; it holds no data.
drop function public.claim_vehicle_task(uuid);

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
  garage_name text,
  garage_phone text,
  body_style text,
  color text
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
    (select g.garage_name from public.garage_profiles g where g.user_id = v.user_id),
    (select g.phone from public.garage_profiles g where t.kind = 'listing' and g.user_id = v.user_id),
    (select p.body_style from public.vehicle_prefills p
      where t.kind = 'listing' and p.user_id = v.user_id
        and p.draft_id::text = split_part(v.original_photos[1], '/', 2)),
    (select p.color from public.vehicle_prefills p
      where t.kind = 'listing' and p.user_id = v.user_id
        and p.draft_id::text = split_part(v.original_photos[1], '/', 2));
$$;

revoke execute on function public.claim_vehicle_task(uuid) from public, anon, authenticated;
grant execute on function public.claim_vehicle_task(uuid) to service_role;
