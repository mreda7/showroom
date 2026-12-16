-- The photos of a vehicle before its generation, at `<user id>/<draft id>/<photo id>`. Only the function
-- raw-upload writes them, after it checked the real type, the size and the metadata of the bytes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('raw-uploads', 'raw-uploads', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
-- A reset of a hosted database keeps the rows of storage.buckets: replayed, this insert updates the bucket.
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The first folder is the owner. The client reads and deletes its photos; no insert or update policy.
create policy "users read their raw uploads" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'raw-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "users delete their raw uploads" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'raw-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- What the caps of raw-upload need: does the photo exist, how many photos the draft holds, and how
-- many uploads of the owner were created in the last 24 hours. For the function only.
create function public.raw_upload_counts(owner uuid, draft uuid, photo uuid)
returns table (photo_exists boolean, draft_photos integer, recent_uploads integer)
language sql
stable
set search_path = ''
as $$
  -- `storage.objects` has an `owner` column: the parameters are named with the function.
  select
    coalesce(bool_or(o.name = paths.photo), false),
    (count(*) filter (where starts_with(o.name, paths.draft)))::integer,
    (count(*) filter (where o.created_at > now() - interval '24 hours'))::integer
  from
    (select
      raw_upload_counts.owner::text || '/' as owner,
      raw_upload_counts.owner::text || '/' || raw_upload_counts.draft::text || '/' as draft,
      raw_upload_counts.owner::text || '/' || raw_upload_counts.draft::text || '/'
        || raw_upload_counts.photo::text as photo) as paths
    join storage.objects o
      on o.bucket_id = 'raw-uploads' and starts_with(o.name, paths.owner);
$$;

revoke execute on function public.raw_upload_counts(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.raw_upload_counts(uuid, uuid, uuid) to service_role;
