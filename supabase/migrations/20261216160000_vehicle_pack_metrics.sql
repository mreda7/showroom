-- The duration and the AI usage of each pack, to compare with the targets of the generation. Usage is
-- kept in units, never in prices: the report takes the prices, and the targets, when it runs. A row
-- names no user, and outlives its vehicle.
create table public.vehicle_pack_metrics (
  id bigint generated always as identity primary key,
  vehicle_id uuid unique references public.vehicles (id) on delete set null,
  photo_count integer not null check (photo_count between 1 and 6),
  outcome text not null check (outcome in ('completed', 'failed')),
  -- From the accepted generation (the vehicle created) to the final status.
  duration_ms bigint not null check (duration_ms >= 0),
  -- The sum of the usage of the tasks: photoroom_calls, openai_calls, openai_input_tokens,
  -- openai_output_tokens.
  usage jsonb not null default '{}',
  recorded_at timestamptz not null default now()
);

-- Closed to clients: only the service role reads it, and only the trigger writes it.
alter table public.vehicle_pack_metrics enable row level security;

revoke all on public.vehicle_pack_metrics from anon, authenticated, service_role;
grant select on public.vehicle_pack_metrics to service_role;

-- Records a pack when it leaves processing. The tasks of a failed pack that end later are not counted.
-- Writes a table that the service role only reads: security definer, for the trigger only.
create function public.record_vehicle_pack_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.vehicle_pack_metrics (vehicle_id, photo_count, outcome, duration_ms, usage)
  values (
    new.id,
    cardinality(new.original_photos),
    new.status,
    greatest(0, round(extract(epoch from now() - new.created_at) * 1000)),
    coalesce(
      (
        select jsonb_object_agg(totals.unit, totals.amount)
        from (
          select unit.key as unit, sum(unit.value::numeric) as amount
          from public.vehicle_pack_tasks t, jsonb_each_text(t.usage) as unit
          where t.vehicle_id = new.id
          group by unit.key
        ) as totals
      ),
      '{}'
    )
  )
  on conflict (vehicle_id) do nothing;
  return null;
end;
$$;

-- A trigger function: nobody calls it.
revoke execute on function public.record_vehicle_pack_metrics()
  from public, anon, authenticated, service_role;

create trigger record_vehicle_pack_metrics
  after update of status on public.vehicles
  for each row
  when (old.status = 'processing' and new.status in ('completed', 'failed'))
  execute function public.record_vehicle_pack_metrics();

-- Per photo count, the packs recorded since `since`: how many, how many failed, the median and the
-- 95th percentile of the durations of the completed packs in seconds, whether they are under the
-- targets, and the average cost of a pack, failed packs included, from `prices` (a price per unit, for
-- example {"photoroom_calls": 0.1}). The cost is null when a unit used has no price.
create function public.vehicle_pack_report(
  since timestamptz,
  median_target_s numeric,
  p95_target_s numeric,
  prices jsonb
)
returns table (
  photo_count integer,
  packs bigint,
  failed bigint,
  median_s numeric,
  p95_s numeric,
  median_met boolean,
  p95_met boolean,
  cost_per_pack numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with costed as (
    select m.photo_count, m.outcome, m.duration_ms,
      (
        select case
          when coalesce(bool_and(prices ? unit.key), true)
            then coalesce(sum(unit.value::numeric * (prices ->> unit.key)::numeric), 0)
        end
        from jsonb_each_text(m.usage) as unit
      ) as cost
    from public.vehicle_pack_metrics m
    where m.recorded_at >= since
  ),
  grouped as (
    select c.photo_count,
      count(*) as packs,
      count(*) filter (where c.outcome = 'failed') as failed,
      round((percentile_cont(0.5) within group (order by c.duration_ms)
        filter (where c.outcome = 'completed'))::numeric / 1000, 3) as median_s,
      round((percentile_cont(0.95) within group (order by c.duration_ms)
        filter (where c.outcome = 'completed'))::numeric / 1000, 3) as p95_s,
      case when bool_or(c.cost is null) then null else avg(c.cost) end as cost_per_pack
    from costed c
    group by c.photo_count
  )
  select g.photo_count, g.packs, g.failed, g.median_s, g.p95_s,
    g.median_s < median_target_s, g.p95_s < p95_target_s, g.cost_per_pack
  from grouped g
  order by g.photo_count;
$$;

revoke execute on function public.vehicle_pack_report(timestamptz, numeric, numeric, jsonb)
  from public, anon, authenticated;
grant execute on function public.vehicle_pack_report(timestamptz, numeric, numeric, jsonb)
  to service_role;
