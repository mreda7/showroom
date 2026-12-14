-- Objects that the API never exposes.
create schema private;

create table private.disposable_email_domains (
  domain text primary key check (domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$')
);

alter table private.disposable_email_domains enable row level security;

-- Only the auth server: it calls the hook and changes the users.
grant usage on schema private to supabase_auth_admin;
grant select on private.disposable_email_domains to supabase_auth_admin;

create policy "the auth server reads the list" on private.disposable_email_domains
  for select to supabase_auth_admin
  using (true);

-- Null when the address is missing or malformed.
create function private.is_disposable_email(email text) returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  domain text := rtrim(lower(substring(email from '^.+@([^@]+)$')), '.');
  labels text[] := string_to_array(domain, '.');
  candidates text[];
begin
  if domain is null or domain !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' then
    return null;
  end if;

  -- The domain and its parents: a.b.com, b.com, com.
  select array_agg(array_to_string(labels[first:], '.')) into candidates
  from generate_series(1, array_length(labels, 1)) as first;

  return exists (
    select from private.disposable_email_domains as listed
    where listed.domain = any (candidates)
  );
end;
$$;

-- Hook "Before User Created". The client recognizes the message, which never holds the address.
create function public.refuse_disposable_email(event jsonb) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if coalesce(private.is_disposable_email(event -> 'user' ->> 'email'), true) then
    return '{"error": {"http_code": 400, "message": "disposable_email_domain"}}';
  end if;
  return '{}';
end;
$$;

-- The hook does not run when a user changes their address. Only a new value is checked, so that an
-- account whose domain is listed later still works. A value without a domain passes: the auth server
-- checks the format, and writes a hash there when it soft deletes a user.
create function private.refuse_disposable_email_change() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (new.email is distinct from old.email and private.is_disposable_email(new.email))
    or (
      new.email_change is distinct from old.email_change
      and private.is_disposable_email(new.email_change)
    )
  then
    raise exception 'disposable_email_domain' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function private.is_disposable_email(text) from public;
revoke execute on function private.refuse_disposable_email_change() from public;
revoke execute on function public.refuse_disposable_email(jsonb)
  from public, anon, authenticated, service_role;

grant execute on function private.is_disposable_email(text) to supabase_auth_admin;
grant execute on function public.refuse_disposable_email(jsonb) to supabase_auth_admin;

create trigger refuse_disposable_email_change
  before update of email, email_change on auth.users
  for each row execute function private.refuse_disposable_email_change();
