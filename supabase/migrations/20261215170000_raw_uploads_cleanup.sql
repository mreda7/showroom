-- Photos of a draft that never became a vehicle are deleted after 24 hours. The database lists them; the
-- function raw-uploads-cleanup deletes them through the Storage API, which also removes the bytes: hosted
-- Storage refuses a SQL delete on `storage.objects`.

-- The paths that a vehicle still uses: none until the vehicles exist. BON-242 (M2-US3-T2) redefines it
-- with the paths of `vehicles.original_photos`.
create function public.raw_upload_paths_in_use()
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select null::text where false;
$$;

-- At most 1000 names of raw-uploads older than `max_age` and not in use, the oldest first. The next run
-- takes the rest.
create function public.raw_uploads_to_delete(max_age interval)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'raw-uploads'
    and o.created_at < now() - max_age
    and not exists (
      select 1 from public.raw_upload_paths_in_use() as in_use (path) where in_use.path = o.name
    )
  order by o.created_at
  limit 1000;
$$;

revoke execute on function public.raw_upload_paths_in_use() from public, anon, authenticated;
revoke execute on function public.raw_uploads_to_delete(interval) from public, anon, authenticated;
grant execute on function public.raw_upload_paths_in_use() to service_role;
grant execute on function public.raw_uploads_to_delete(interval) to service_role;

-- Every hour, at minute 17, pg_cron asks pg_net to call the function. Its URL and its secret are in Vault,
-- set by hand on each hosted project (docs/environments.md): without one of them, the job sends nothing.
-- From https://supabase.com/docs/guides/functions/schedule-functions (checked 2026-12-15).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
-- Supabase grants `net.http_get` and `net.http_post` to the client roles, and `postgres` cannot revoke
-- them. The API does not expose the schema `net`: see tests/integration/support/guard.ts.

select cron.schedule(
  'raw-uploads-cleanup',
  '17 * * * *',
  $$
  select net.http_post(
    url := url.decrypted_secret,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Cleanup-Secret', secret.decrypted_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  from
    (select decrypted_secret from vault.decrypted_secrets
      where name = 'raw_uploads_cleanup_url') as url,
    (select decrypted_secret from vault.decrypted_secrets
      where name = 'raw_uploads_cleanup_secret') as secret;
  $$
);
