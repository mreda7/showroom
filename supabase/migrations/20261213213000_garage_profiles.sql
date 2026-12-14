create table public.garage_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  -- Null means "to be asked". The spaces are the ones that create_garage_profile() trims: a name
  -- that it accepts and this rule refuses would block the sign-up.
  garage_name text check (
    char_length(garage_name) between 1 and 80
    and garage_name = btrim(garage_name, E' \t\n\v\f\r  ')
  ),
  phone text check (char_length(phone) between 1 and 30),
  -- The first folder is the owner, so that a storage policy can check it.
  logo_path text check (
    starts_with(logo_path, user_id::text || '/')
    and strpos(logo_path, '..') = 0
    and char_length(logo_path) <= 255
  ),
  stripe_customer_id text unique,
  utm jsonb,
  created_at timestamptz not null default now()
);

alter table public.garage_profiles enable row level security;

grant select, update (garage_name, phone, logo_path) on public.garage_profiles to authenticated;
grant select, insert, update, delete on public.garage_profiles to service_role;

create policy "users read their profile" on public.garage_profiles
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "users update their profile" on public.garage_profiles
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- An error here blocks the sign-up, and anyone can send any metadata to the API: a wrong name is
-- corrected or ignored, never refused.
create function public.create_garage_profile() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  spaces constant text := E' \t\n\v\f\r  ';
  name text;
begin
  if jsonb_typeof(new.raw_user_meta_data -> 'garage_name') = 'string' then
    name := btrim(new.raw_user_meta_data ->> 'garage_name', spaces);
    name := nullif(rtrim(left(name, 80), spaces), '');
  end if;

  insert into public.garage_profiles (user_id, garage_name) values (new.id, name);
  return new;
end;
$$;

revoke execute on function public.create_garage_profile() from public, anon, authenticated;

create trigger create_garage_profile
  after insert on auth.users
  for each row execute function public.create_garage_profile();

-- The users created before the trigger.
insert into public.garage_profiles (user_id)
select id from auth.users
on conflict (user_id) do nothing;
