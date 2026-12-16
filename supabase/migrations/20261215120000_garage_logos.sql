-- The logos of the garages. Only the function garage-logo writes them, after it checked the real type of
-- the bytes: Storage only checks the declared type. The client reads its own logo through signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('garage-logos', 'garage-logos', false, 2097152, array['image/png', 'image/jpeg'])
-- A reset of a hosted database keeps the rows of storage.buckets: replayed, this insert updates the bucket.
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The first folder is the owner. No insert, update or delete policy: the client never writes.
create policy "users read their garage logo" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'garage-logos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- One fixed path per owner, written by the function only: no path trick can reach another folder.
revoke update (logo_path) on public.garage_profiles from authenticated;

alter table public.garage_profiles drop constraint garage_profiles_check;
-- A path that a client wrote before this migration points to no file: the bucket is created above.
update public.garage_profiles set logo_path = null
where logo_path is not null and logo_path <> user_id::text || '/logo';
alter table public.garage_profiles add constraint garage_profiles_logo_path_check
  check (logo_path is null or logo_path = user_id::text || '/logo');

-- The format that the form stores, for example `06 12 34 56 78`. Not valid: older rows are not checked.
alter table public.garage_profiles add constraint garage_profiles_phone_format
  check (phone is null or phone ~ '^0[1-9]( [0-9]{2}){4}$') not valid;
