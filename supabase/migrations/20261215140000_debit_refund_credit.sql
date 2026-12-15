-- Uses 1 credit for a vehicle, whatever its number of photos, in the caller's transaction: the
-- caller creates the vehicle and debits in one transaction. One debit per vehicle: a second call
-- returns the first entry. Errors: the message is a machine code, without personal data.
create function public.debit_credit(owner_id uuid, vehicle uuid, photo_count integer)
returns public.credit_ledger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  entry public.credit_ledger;
  bucket record;
begin
  if owner_id is null or vehicle is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;
  if photo_count is null or photo_count not between 1 and 6 then
    raise exception 'invalid_photo_count' using errcode = 'invalid_parameter_value';
  end if;

  -- No balance row to lock: the debits of one user wait for each other until the commit.
  perform pg_advisory_xact_lock(hashtextextended('credit_ledger:' || owner_id::text, 0));

  select * into entry from public.credit_ledger where reference = 'debit:' || vehicle;
  if found then
    if entry.user_id = owner_id then
      return entry;
    end if;
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  -- A bucket is one source and one expiry. Order: subscription, trial, purchase; then the credits
  -- lost first. A trial credit covers at most 4 photos.
  select source, expires_at into bucket
  from public.credit_ledger
  where user_id = owner_id
    and (expires_at is null or expires_at > now())
    and (source <> 'trial' or photo_count <= 4)
  group by source, expires_at
  having sum(amount) > 0
  order by
    case source when 'subscription' then 1 when 'trial' then 2 else 3 end,
    expires_at asc nulls last
  limit 1;

  if not found then
    if photo_count > 4 and exists (
      select from public.credit_ledger
      where user_id = owner_id and source = 'trial' and (expires_at is null or expires_at > now())
      group by expires_at
      having sum(amount) > 0
    ) then
      raise exception 'photo_limit';
    end if;
    raise exception 'no_credit';
  end if;

  insert into public.credit_ledger (user_id, amount, source, reason, expires_at, reference, vehicle_id)
  values (owner_id, -1, bucket.source, 'debit', bucket.expires_at, 'debit:' || vehicle, vehicle)
  on conflict (reference) do nothing
  returning * into entry;

  if not found then
    -- Debited at the same time for another user, who holds another lock.
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;
  return entry;
end;
$$;

-- Gives back the credit of a vehicle, once, to the source and expiry of its debit: a refund to a
-- bucket that has expired since does not count. A second call returns the first refund.
create function public.refund_credit(vehicle uuid)
returns public.credit_ledger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  debited public.credit_ledger;
  entry public.credit_ledger;
begin
  select * into debited from public.credit_ledger where reference = 'debit:' || vehicle;
  if not found then
    raise exception 'no_debit' using errcode = 'no_data_found';
  end if;

  insert into public.credit_ledger (user_id, amount, source, reason, expires_at, reference, vehicle_id)
  values (
    debited.user_id, 1, debited.source, 'refund', debited.expires_at, 'refund:' || vehicle,
    debited.vehicle_id
  )
  on conflict (reference) do nothing
  returning * into entry;

  if not found then
    select * into entry from public.credit_ledger where reference = 'refund:' || vehicle;
  end if;
  return entry;
end;
$$;

revoke execute on function public.debit_credit(uuid, uuid, integer)
  from public, anon, authenticated;
revoke execute on function public.refund_credit(uuid) from public, anon, authenticated;

grant execute on function public.debit_credit(uuid, uuid, integer) to service_role;
grant execute on function public.refund_credit(uuid) to service_role;
