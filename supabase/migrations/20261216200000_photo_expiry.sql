-- The photos of a completed vehicle expire at `photos_expire_at`, 60 days after its generation. From
-- that instant, Storage refuses to read them; within the hour, the function raw-uploads-cleanup deletes
-- them through the Storage API. The vehicle, its details and its listing stay: nothing here changes a
-- row. A vehicle without an expiry never expires.

-- The uploads of a vehicle stay while it is processing, while its photos have not expired, and 24 hours
-- after a failure, so that the user can retry.
create or replace function public.raw_upload_paths_in_use()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select unnest(v.original_photos)
  from public.vehicles v
  where v.status = 'processing'
    or (v.status = 'completed' and (v.photos_expire_at is null or v.photos_expire_at > now()))
    or (v.status = 'failed' and v.created_at > now() - interval '24 hours');
$$;

-- At most 1000 names of raw-uploads not in use, the oldest first: those older than `max_age`, and the
-- originals of expired vehicles. The next run takes the rest. A retry reuses the originals of the
-- vehicle it retries: an original stays while one of its vehicles uses it.
create or replace function public.raw_uploads_to_delete(max_age interval)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'raw-uploads'
    and (
      o.created_at < now() - max_age
      or o.name in (
        select unnest(v.original_photos)
        from public.vehicles v
        where v.status = 'completed' and v.photos_expire_at <= now()
      )
    )
    and not exists (
      select 1 from public.raw_upload_paths_in_use() as in_use (path) where in_use.path = o.name
    )
  order by o.created_at
  limit 1000;
$$;

-- At most 1000 names of showroom-outputs, the oldest first, at `<user id>/<vehicle id>/...`, whose
-- vehicle expired, failed, or no longer exists. Those of a processing vehicle stay: the runner writes
-- them.
create function public.showroom_outputs_to_delete()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'showroom-outputs'
    and not exists (
      select 1
      from public.vehicles v
      where v.id::text = (storage.foldername(o.name))[2]
        and (
          v.status = 'processing'
          or (
            v.status = 'completed'
            and (v.photos_expire_at is null or v.photos_expire_at > now())
          )
        )
    )
  order by o.created_at
  limit 1000;
$$;

revoke execute on function public.showroom_outputs_to_delete() from public, anon, authenticated;
grant execute on function public.showroom_outputs_to_delete() to service_role;

-- The client reads the outputs of a completed vehicle until its photos expire.
alter policy "users read the outputs of their completed vehicles" on storage.objects
  using (
    bucket_id = 'showroom-outputs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.vehicles v
      where v.user_id = (select auth.uid())
        and v.id::text = (storage.foldername(name))[2]
        and v.status = 'completed'
        and (v.photos_expire_at is null or v.photos_expire_at > now())
    )
  );

-- The client reads its uploads, except the originals of an expired vehicle that no vehicle of the user
-- still uses. A draft photo of no vehicle stays readable.
alter policy "users read their raw uploads" on storage.objects
  using (
    bucket_id = 'raw-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not (
      exists (
        select 1 from public.vehicles v
        where v.user_id = (select auth.uid())
          and v.status = 'completed'
          and v.photos_expire_at <= now()
          and objects.name = any (v.original_photos)
      )
      and not exists (
        select 1 from public.vehicles v
        where v.user_id = (select auth.uid())
          and objects.name = any (v.original_photos)
          and not (v.status = 'completed' and coalesce(v.photos_expire_at <= now(), false))
      )
    )
  );
