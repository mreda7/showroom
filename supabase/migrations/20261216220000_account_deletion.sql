-- The files of a user in the three buckets with a folder per user, for the function delete-account. It
-- removes them through the Storage API, then lists again until nothing is left. For the function only.
create function public.user_storage_objects(owner uuid)
returns table (bucket_id text, name text)
language sql
stable
security invoker
set search_path = ''
as $$
  -- `storage.objects` has an `owner` column: the parameter is named with the function.
  select o.bucket_id, o.name
  from storage.objects o
  where o.bucket_id in ('raw-uploads', 'showroom-outputs', 'garage-logos')
    and starts_with(o.name, user_storage_objects.owner::text || '/')
  limit 1000;
$$;

revoke execute on function public.user_storage_objects(uuid) from public, anon, authenticated;
grant execute on function public.user_storage_objects(uuid) to service_role;
