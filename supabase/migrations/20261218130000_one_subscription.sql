-- One subscription per user. A subscription session in progress blocks the other plan, a non-ended
-- subscription blocks both, and the webhook finds a second one that Stripe created anyway.

-- One subscription session in progress per user, across both plans. The previous index allowed one per
-- plan: keep the newer one and expire the other, or the index fails on existing rows.
update public.checkout_sessions c set status = 'expired'
where c.offer in ('starter', 'pro') and c.status in ('creating', 'open')
  and c.id <> (
    select k.id from public.checkout_sessions k
    where k.user_id = c.user_id and k.offer in ('starter', 'pro') and k.status in ('creating', 'open')
    order by k.created_at desc, k.id desc
    limit 1
  );

create unique index checkout_sessions_one_plan
  on public.checkout_sessions (user_id) where offer in ('starter', 'pro') and status in ('creating', 'open');

-- As before, and for Starter and Pro: raises `already_subscribed` when the user has a non-ended
-- subscription, and `checkout_busy` while a session of the other plan is in progress. A row of the other
-- plan still `creating` after 60 seconds, or `open` past its expiry, is expired.
create or replace function public.reserve_checkout(owner uuid, offer text, credits integer)
returns table (id uuid, status text, stripe_session_id text)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  wanted constant text := reserve_checkout.offer;
  amount constant integer := reserve_checkout.credits;
  plans constant text[] := array['starter', 'pro'];
  is_plan constant boolean := reserve_checkout.offer = any (array['starter', 'pro']);
  active public.checkout_sessions;
begin
  if owner is null or wanted is null or amount is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('checkout_sessions:' || owner::text, 0));

  if wanted = 'discovery' and exists (
    select from public.checkout_sessions c
    where c.user_id = owner and c.offer = 'discovery' and c.status = 'complete'
  ) then
    raise exception 'already_bought';
  end if;

  if is_plan and exists (
    select from public.subscriptions s
    where s.user_id = owner
      and s.status in ('incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused')
  ) then
    raise exception 'already_subscribed';
  end if;

  if is_plan then
    select * into active from public.checkout_sessions c
    where c.user_id = owner and c.offer = any (plans) and c.offer <> wanted
      and c.status in ('creating', 'open');
    if found then
      if (active.status = 'creating' and active.created_at > now() - interval '60 seconds')
        or (active.status = 'open' and (active.expires_at is null or active.expires_at > now()))
      then
        raise exception 'checkout_busy';
      end if;
      update public.checkout_sessions c set status = 'expired' where c.id = active.id;
    end if;
  end if;

  select * into active from public.checkout_sessions c
  where c.user_id = owner and c.offer = wanted and c.status in ('creating', 'open');
  if found then
    if active.status = 'open' then
      return query select active.id, active.status, active.stripe_session_id;
      return;
    end if;
    if active.created_at > now() - interval '60 seconds' then
      raise exception 'checkout_busy';
    end if;
    update public.checkout_sessions c set status = 'expired' where c.id = active.id;
  end if;

  if (
    select count(*) from public.checkout_sessions c
    where c.user_id = owner and c.created_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'rate_limited';
  end if;

  begin
    insert into public.checkout_sessions (user_id, offer, credits)
    values (owner, wanted, amount)
    returning * into active;
  exception when unique_violation then
    -- Unreachable under the lock: a session in progress is another request's.
    raise exception 'checkout_busy';
  end;
  return query select active.id, active.status, active.stripe_session_id;
end;
$$;

-- The Stripe id of the newer of two non-ended subscriptions of the user (by `created_at`, then by id),
-- or null when there is at most one. Called by `stripe-webhook`, which cancels it.
create function public.newer_duplicate_subscription(owner uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  found_ids text[];
begin
  if owner is null then
    raise exception 'invalid_argument' using errcode = 'invalid_parameter_value';
  end if;

  -- The lock of sync_subscription: the writes of one user wait for each other.
  perform pg_advisory_xact_lock(hashtextextended('credit_ledger:' || owner::text, 0));

  select array_agg(s.stripe_subscription_id order by s.created_at desc, s.id desc)
  into found_ids
  from public.subscriptions s
  where s.user_id = owner
    and s.status in ('incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused');

  if coalesce(array_length(found_ids, 1), 0) < 2 then
    return null;
  end if;
  return found_ids[1];
end;
$$;

revoke execute on function public.newer_duplicate_subscription(uuid)
  from public, anon, authenticated;
grant execute on function public.newer_duplicate_subscription(uuid) to service_role;
