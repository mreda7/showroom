-- Retention of the credit data: a trial claim is kept 3 years, so that a deleted account does not get a
-- second trial at once; an entry left by a deleted account is kept 10 years, as an accounting record.
-- An entry of an existing account is never deleted.

-- The append-only trigger gets a second exception: a delete by purge_credit_data(), only of an entry
-- without user. The setting is local to the transaction, and the purge turns it off when it is done.
create or replace function public.refuse_credit_ledger_change() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and pg_trigger_depth() > 1
    and (new.user_id is null or new.user_id = old.user_id)
    and (new.vehicle_id is null or new.vehicle_id = old.vehicle_id)
    and to_jsonb(new) - 'user_id' - 'vehicle_id' = to_jsonb(old) - 'user_id' - 'vehicle_id'
  then
    return new;
  end if;
  if tg_op = 'DELETE'
    and old.user_id is null
    and current_setting('app.credit_purge', true) = 'on'
  then
    return old;
  end if;
  raise exception 'append_only';
end;
$$;

-- Deletes only the data past its retention: running it again deletes nothing more.
create function public.purge_credit_data() returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.trial_claims
  where created_at < now() - interval '3 years';

  perform set_config('app.credit_purge', 'on', true);
  delete from public.credit_ledger
  where user_id is null and created_at < now() - interval '10 years';
  perform set_config('app.credit_purge', 'off', true);
end;
$$;

revoke execute on function public.purge_credit_data() from public, anon, authenticated;

-- Once a day, at 03:23 UTC, in SQL only: no call and no secret.
select cron.schedule('purge-credit-data', '23 3 * * *', 'select public.purge_credit_data()');
