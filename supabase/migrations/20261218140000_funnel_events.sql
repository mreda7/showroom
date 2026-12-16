-- The campaign of a demo: the values of its `/essai` address, as `campaign_of()` keeps them. Purged with
-- its attempt after 24 hours. It is never linked to an account: only the event of a successful demo
-- copies it. As on `events`, a value that campaign_of() turns into null (`{}`, a text) is refused.
alter table public.demo_attempts
  add column campaign jsonb check (
    campaign is null or campaign is not distinct from public.campaign_of(campaign)
  );

-- Reserves an attempt as reserve_demo_attempt(ip_hmac, daily_cap), with the campaign of its address.
-- Invalid values are dropped, never refused. The function calls the two-argument version when the
-- address has no campaign, so the version already deployed keeps working.
create function public.reserve_demo_attempt(ip_hmac text, daily_cap integer, campaign jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  attempt uuid := public.reserve_demo_attempt(
    reserve_demo_attempt.ip_hmac, reserve_demo_attempt.daily_cap
  );
begin
  update public.demo_attempts a
  set campaign = public.campaign_of(reserve_demo_attempt.campaign)
  where a.id = attempt;
  return attempt;
end;
$$;

revoke execute on function public.reserve_demo_attempt(text, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.reserve_demo_attempt(text, integer, jsonb) to service_role;

-- The steps of the funnel, written by triggers on the rows that prove them: no client writes an event,
-- and the user always comes from the row. `on conflict do nothing` with the unique reference and the
-- index `events_once_per_account` keeps a retried webhook, a second confirmation or a renewal from
-- counting twice. An event never makes a sign-up, a payment or a pack fail: on an error, a warning
-- with the state only.
create function public.record_funnel_event() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  step text;
  owner uuid;
  source_id text;
  details jsonb := '{}';
begin
  case tg_table_name
    -- A demo has no account: only the campaign of its address.
    when 'demo_attempts' then
      step := 'demo_completed';
      source_id := new.id::text;
      if new.campaign is not null then
        details := jsonb_build_object('campaign', new.campaign);
      end if;
    -- Verified at creation (Google) or at the confirmation. The reference is random: it never names
    -- the account, and the index keeps one per account.
    when 'users' then
      step := 'signup_completed';
      owner := new.id;
      source_id := gen_random_uuid()::text;
    -- A pack generated with the trial credit. A failed pack is refunded: it was not generated.
    when 'vehicles' then
      if not exists (
        select from public.credit_ledger l
        where l.reference = 'debit:' || new.id and l.source = 'trial'
      ) then
        return null;
      end if;
      step := 'free_pack_generated';
      owner := new.user_id;
      source_id := new.id::text;
    when 'checkout_sessions' then
      step := 'checkout_started';
      owner := new.user_id;
      source_id := new.id::text;
    -- A grant of a purchase, or of a subscription: the index keeps the first payment only.
    when 'credit_ledger' then
      step := case new.source when 'purchase' then 'pack_purchased' else 'subscription_paid' end;
      owner := new.user_id;
      source_id := new.id::text;
  end case;

  insert into public.events (name, user_id, reference, properties)
  values (step, owner, step || ':' || source_id, details)
  on conflict do nothing;
  return null;
exception when others then
  raise warning 'record_funnel_event failed: %', sqlstate;
  return null;
end;
$$;

-- A trigger function: nobody calls it.
revoke execute on function public.record_funnel_event()
  from public, anon, authenticated, service_role;

create trigger record_demo_completed
  after update of status on public.demo_attempts
  for each row
  when (new.status = 'succeeded' and old.status is distinct from 'succeeded')
  execute function public.record_funnel_event();

create trigger record_signup_completed
  after insert or update of email_confirmed_at on auth.users
  for each row
  when (new.email_confirmed_at is not null)
  execute function public.record_funnel_event();

create trigger record_free_pack_generated
  after update of status on public.vehicles
  for each row
  when (old.status = 'processing' and new.status = 'completed')
  execute function public.record_funnel_event();

create trigger record_checkout_started
  after insert on public.checkout_sessions
  for each row
  execute function public.record_funnel_event();

create trigger record_payment
  after insert on public.credit_ledger
  for each row
  when (new.reason = 'grant' and new.source in ('purchase', 'subscription'))
  execute function public.record_funnel_event();

-- Per campaign, the count of each step and its conversion from the previous step (4 decimals; null
-- when the previous count is 0). Demos are counted by date, with the campaign of their own address:
-- they are never linked to an account. Accounts form a cohort: those verified in [since, until), with
-- the campaign of their creation; a later step counts the accounts of the cohort that reached it,
-- within `within` of their sign-up when it is given. `paid`: a pack or a subscription. Counts and
-- rates only: the reader compares them, and the window is a parameter. One row per campaign, with a
-- count and a conversion per step, zeros included. No campaign: three nulls, last.
create function public.funnel_report(since timestamptz, until timestamptz, within interval default null)
returns table (
  utm_source text,
  utm_medium text,
  utm_campaign text,
  demo_completed bigint,
  signup_completed bigint,
  free_pack_generated bigint,
  checkout_started bigint,
  pack_purchased bigint,
  subscription_paid bigint,
  paid bigint,
  signup_completed_conversion numeric,
  free_pack_generated_conversion numeric,
  checkout_started_conversion numeric,
  pack_purchased_conversion numeric,
  subscription_paid_conversion numeric,
  paid_conversion numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with cohort as (
    select e.user_id, e.created_at, p.utm as campaign
    from public.events e
    left join public.garage_profiles p on p.user_id = e.user_id
    where e.name = 'signup_completed'
      and e.user_id is not null
      and e.created_at >= since and e.created_at < until
  ),
  steps as (
    select e.properties -> 'campaign' as campaign, e.name as step, null::uuid as user_id
    from public.events e
    where e.name = 'demo_completed' and e.created_at >= since and e.created_at < until
    union all
    select c.campaign, 'signup_completed', c.user_id
    from cohort c
    union all
    select c.campaign, e.name, c.user_id
    from cohort c
    join public.events e on e.user_id = c.user_id
    where e.name in ('free_pack_generated', 'checkout_started', 'pack_purchased', 'subscription_paid')
      and (within is null or e.created_at <= c.created_at + within)
  ),
  counts as (
    select
      s.campaign ->> 'utm_source' as utm_source,
      s.campaign ->> 'utm_medium' as utm_medium,
      s.campaign ->> 'utm_campaign' as utm_campaign,
      count(*) filter (where s.step = 'demo_completed') as demo_completed,
      count(distinct s.user_id) filter (where s.step = 'signup_completed') as signup_completed,
      count(distinct s.user_id) filter (where s.step = 'free_pack_generated') as free_pack_generated,
      count(distinct s.user_id) filter (where s.step = 'checkout_started') as checkout_started,
      count(distinct s.user_id) filter (where s.step = 'pack_purchased') as pack_purchased,
      count(distinct s.user_id) filter (where s.step = 'subscription_paid') as subscription_paid,
      count(distinct s.user_id) filter (where s.step in ('pack_purchased', 'subscription_paid'))
        as paid
    from steps s
    group by 1, 2, 3
  )
  select c.utm_source, c.utm_medium, c.utm_campaign,
    c.demo_completed, c.signup_completed, c.free_pack_generated, c.checkout_started,
    c.pack_purchased, c.subscription_paid, c.paid,
    round(c.signup_completed::numeric / nullif(c.demo_completed, 0), 4),
    round(c.free_pack_generated::numeric / nullif(c.signup_completed, 0), 4),
    round(c.checkout_started::numeric / nullif(c.free_pack_generated, 0), 4),
    round(c.pack_purchased::numeric / nullif(c.checkout_started, 0), 4),
    round(c.subscription_paid::numeric / nullif(c.checkout_started, 0), 4),
    round(c.paid::numeric / nullif(c.checkout_started, 0), 4)
  from counts c
  order by c.utm_source nulls last, c.utm_medium nulls last, c.utm_campaign nulls last;
$$;

revoke execute on function public.funnel_report(timestamptz, timestamptz, interval)
  from public, anon, authenticated;
grant execute on function public.funnel_report(timestamptz, timestamptz, interval) to service_role;
