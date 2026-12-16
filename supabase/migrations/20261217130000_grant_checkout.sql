-- Grants the credits of a paid Checkout session, from the row that the function `checkout` created:
-- the user and the number of credits never come from the event. One entry per session, whatever the
-- number of events: its reference is `checkout:<session id>`. The row becomes `complete`. Called by
-- the function `stripe-webhook`; `granted` is false when the session was already granted.
create function public.grant_checkout(session text)
returns table (granted boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  checkout public.checkout_sessions;
  entry uuid;
begin
  if session is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  -- Locked until the commit: a deletion of the account waits, or has already removed the row.
  select * into checkout from public.checkout_sessions c
  where c.stripe_session_id = session
  for update;
  if not found then
    raise exception 'unknown_session' using errcode = 'no_data_found';
  end if;

  -- The same lock as debit_credit: the entries of one user wait for each other.
  perform pg_advisory_xact_lock(hashtextextended('credit_ledger:' || checkout.user_id::text, 0));

  insert into public.credit_ledger (user_id, amount, source, reason, expires_at, reference)
  values (checkout.user_id, checkout.credits, 'purchase', 'grant', null, 'checkout:' || session)
  on conflict (reference) do nothing
  returning id into entry;

  update public.checkout_sessions c set status = 'complete'
  where c.id = checkout.id and c.status <> 'complete';

  return query select entry is not null;
end;
$$;

revoke execute on function public.grant_checkout(text) from public, anon, authenticated;
grant execute on function public.grant_checkout(text) to service_role;
