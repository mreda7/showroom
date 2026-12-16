-- The list of vehicles reads a user's rows newest first, with the id to break ties (keyset paging).
create index if not exists vehicles_user_history on public.vehicles (user_id, created_at desc, id desc);

-- Its prefix: the new index serves every query that used it.
drop index if exists public.vehicles_user_created;
