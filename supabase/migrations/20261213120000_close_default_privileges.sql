-- New objects of `public` are closed to clients: each migration grants what it needs, explicitly.
-- Supabase opens them by default to `anon` and `authenticated`.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;

-- PostgreSQL itself lets PUBLIC execute every new function. That default is global: revoking it
-- for one schema has no effect.
alter default privileges for role postgres
  revoke execute on functions from public;
