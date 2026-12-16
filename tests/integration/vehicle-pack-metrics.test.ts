import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'

const SPECS = { year: 2019, mileage: 85000, fuel_gearbox: 'Diesel', price: 12900, notes: null }
const REPORT = 'public.vehicle_pack_report(timestamptz, numeric, numeric, jsonb)'
/** Arbitrary unit prices of the tests: the real prices never enter the repository. */
const PRICES = {
  photoroom_calls: 2,
  openai_calls: 1,
  openai_input_tokens: 0.01,
  openai_output_tokens: 0.1,
}

interface MetricsRow {
  vehicle_id: string | null
  photo_count: number
  outcome: string
  duration_ms: number
  usage: Record<string, number>
}

interface ReportRow {
  photo_count: number
  packs: number
  failed: number
  median_s: number | null
  p95_s: number | null
  median_met: boolean | null
  p95_met: boolean | null
  cost_per_pack: number | null
}

let db: Client
let actors: TestActors

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await actors.cleanup()
  await db.end()
})

/**
 * Starts a pack of `photos` photos for user A, accepted `ageSeconds` ago. Run in a rolled-back
 * transaction: `now()` stays the same, so durations are exact, and no worker is ever called.
 */
async function startPack(photos: number, ageSeconds: number): Promise<string> {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, 10, 'purchase', 'grant', 'purchase:' || gen_random_uuid())`,
    [actors.userA.id],
  )
  const draft = crypto.randomUUID()
  const paths = Array.from(
    { length: photos },
    () => `${actors.userA.id}/${draft}/${crypto.randomUUID()}`,
  )
  const { rows } = await db.query<{ id: string }>(
    `select (public.start_vehicle_pack($1, gen_random_uuid(), 'Peugeot 308', $2, 'bright_studio',
      false, $3)).id`,
    [actors.userA.id, SPECS, paths],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('the pack did not start')
  await db.query(
    `update public.vehicles set created_at = now() - make_interval(secs => $2) where id = $1`,
    [id, ageSeconds],
  )
  return id
}

async function tasksOf(vehicleId: string): Promise<{ id: string; kind: string }[]> {
  const { rows } = await db.query<{ id: string; kind: string }>(
    `select id, kind from public.vehicle_pack_tasks where vehicle_id = $1 order by kind desc, position`,
    [vehicleId],
  )
  return rows
}

/** Claims the task and records its result, as the worker does. */
async function runTask(taskId: string, succeeded: boolean, usage: Record<string, number>) {
  await db.query('select * from public.claim_vehicle_task($1)', [taskId])
  const { rows } = await db.query<{ outcome: string }>(
    `select public.complete_vehicle_task($1, $2, $3, null, $4, 1) as outcome`,
    [taskId, succeeded, succeeded ? 'output/path' : null, usage],
  )
  return rows[0]?.outcome
}

async function metricsOf(vehicleId: string): Promise<MetricsRow[]> {
  const { rows } = await db.query<MetricsRow>(
    `select vehicle_id, photo_count, outcome, duration_ms::int, usage
    from public.vehicle_pack_metrics where vehicle_id = $1`,
    [vehicleId],
  )
  return rows
}

/** Replaces every metrics row with the given ones, recorded now. */
async function seedMetrics(
  rows: { photos: number; outcome: string; ms: number; usage?: Record<string, number> }[],
) {
  await db.query('delete from public.vehicle_pack_metrics')
  for (const { photos, outcome, ms, usage = {} } of rows) {
    await db.query(
      `insert into public.vehicle_pack_metrics (photo_count, outcome, duration_ms, usage)
      values ($1, $2, $3, $4)`,
      [photos, outcome, ms, usage],
    )
  }
}

/** Runs the report as the service role. */
async function report({
  since = '-infinity',
  median = 15,
  p95 = 30,
  prices = PRICES as object,
} = {}): Promise<ReportRow[]> {
  await db.query('set local role service_role')
  try {
    const { rows } = await db.query<ReportRow>(
      `select photo_count, packs::int, failed::int, median_s::float, p95_s::float, median_met,
        p95_met, cost_per_pack::float
      from public.vehicle_pack_report($1, $2, $3, $4) order by photo_count`,
      [since, median, p95, prices],
    )
    return rows
  } finally {
    await db.query('reset role')
  }
}

describe('recording', () => {
  test('a completed pack records its photo count, its duration and the sum of the usage of its tasks', async () => {
    await rollBackAfter(db, async () => {
      const id = await startPack(2, 12.5)
      const [first, second, listing] = await tasksOf(id)
      if (!first || !second || !listing) throw new Error('the tasks are missing')

      await runTask(first.id, true, {
        photoroom_calls: 1,
        openai_calls: 2,
        openai_input_tokens: 300,
      })
      expect(await metricsOf(id)).toEqual([])
      await runTask(second.id, true, {
        photoroom_calls: 1,
        openai_calls: 2,
        openai_input_tokens: 200,
      })
      const outcome = await runTask(listing.id, true, {
        openai_calls: 1,
        openai_input_tokens: 500,
        openai_output_tokens: 150,
      })

      expect(outcome).toBe('completed')
      expect(await metricsOf(id)).toEqual([
        {
          vehicle_id: id,
          photo_count: 2,
          outcome: 'completed',
          duration_ms: 12500,
          usage: {
            photoroom_calls: 2,
            openai_calls: 5,
            openai_input_tokens: 1000,
            openai_output_tokens: 150,
          },
        },
      ])
    })
  })

  test('a failed pack records its outcome, its duration and the usage of its finished tasks', async () => {
    await rollBackAfter(db, async () => {
      const id = await startPack(4, 7)
      const [first, second] = await tasksOf(id)
      if (!first || !second) throw new Error('the tasks are missing')

      await runTask(first.id, true, { photoroom_calls: 1 })
      const outcome = await runTask(second.id, false, { photoroom_calls: 2, openai_calls: 1 })

      expect(outcome).toBe('failed')
      expect(await metricsOf(id)).toEqual([
        {
          vehicle_id: id,
          photo_count: 4,
          outcome: 'failed',
          duration_ms: 7000,
          usage: { photoroom_calls: 3, openai_calls: 1 },
        },
      ])
    })
  })

  test('a pack failed by the sweep records its duration', async () => {
    await rollBackAfter(db, async () => {
      const id = await startPack(1, 360)

      await db.query('select public.fail_stuck_vehicle_packs()')

      expect(await metricsOf(id)).toEqual([
        { vehicle_id: id, photo_count: 1, outcome: 'failed', duration_ms: 360000, usage: {} },
      ])
    })
  })

  test('a pack still processing records nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await startPack(1, 3)
      const [photo] = await tasksOf(id)
      if (!photo) throw new Error('the task is missing')

      await runTask(photo.id, true, { photoroom_calls: 1 })

      expect(await metricsOf(id)).toEqual([])
    })
  })

  test('deleting a vehicle keeps its metrics, with vehicle_id null', async () => {
    await rollBackAfter(db, async () => {
      await db.query('delete from public.vehicle_pack_metrics')
      const id = await startPack(3, 400)
      await db.query('select public.fail_stuck_vehicle_packs()')
      expect(await metricsOf(id)).toHaveLength(1)

      await db.query('delete from public.vehicles where id = $1', [id])

      const { rows } = await db.query(
        'select vehicle_id, photo_count, outcome, duration_ms::int from public.vehicle_pack_metrics',
      )
      expect(rows).toEqual([
        { vehicle_id: null, photo_count: 3, outcome: 'failed', duration_ms: 400000 },
      ])
    })
  })

  test('the metrics hold no user id', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'vehicle_pack_metrics' order by column_name`,
    )
    expect(rows.map(({ column_name }) => column_name)).not.toContain('user_id')
  })
})

describe('vehicle_pack_report', () => {
  test('gives the percentiles of the completed packs and the failures, per photo count', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([
        { photos: 4, outcome: 'completed', ms: 10000 },
        { photos: 4, outcome: 'completed', ms: 12000 },
        { photos: 4, outcome: 'completed', ms: 14000 },
        { photos: 4, outcome: 'completed', ms: 40000 },
        { photos: 4, outcome: 'failed', ms: 300000 },
        { photos: 6, outcome: 'completed', ms: 20000 },
        { photos: 6, outcome: 'completed', ms: 22000 },
      ])
      return report()
    })

    expect(rows).toEqual([
      expect.objectContaining({ photo_count: 4, packs: 5, failed: 1, median_s: 13, p95_s: 36.1 }),
      expect.objectContaining({ photo_count: 6, packs: 2, failed: 0, median_s: 21, p95_s: 21.9 }),
    ])
  })

  test('compares the median and the 95th percentile with the targets given', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([
        { photos: 4, outcome: 'completed', ms: 10000 },
        { photos: 4, outcome: 'completed', ms: 40000 },
        { photos: 6, outcome: 'completed', ms: 16000 },
        { photos: 6, outcome: 'completed', ms: 16000 },
      ])
      return report({ median: 16, p95: 30 })
    })

    expect(
      rows.map(({ photo_count, median_met, p95_met }) => [photo_count, median_met, p95_met]),
    ).toEqual([
      [4, false, false],
      [6, false, true],
    ])
  })

  test('without a completed pack, the durations and the targets are unknown', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([{ photos: 3, outcome: 'failed', ms: 5000 }])
      return report()
    })

    expect(rows).toEqual([
      {
        photo_count: 3,
        packs: 1,
        failed: 1,
        median_s: null,
        p95_s: null,
        median_met: null,
        p95_met: null,
        cost_per_pack: 0,
      },
    ])
  })

  test('computes the cost per pack from the prices given, failed packs included', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([
        {
          photos: 4,
          outcome: 'completed',
          ms: 10000,
          usage: {
            photoroom_calls: 4,
            openai_calls: 5,
            openai_input_tokens: 1000,
            openai_output_tokens: 100,
          },
        },
        { photos: 4, outcome: 'failed', ms: 9000, usage: { photoroom_calls: 1 } },
      ])
      return report()
    })

    // (4 × 2 + 5 × 1 + 1000 × 0.01 + 100 × 0.1 + 1 × 2) / 2 packs
    expect(rows.map(({ cost_per_pack }) => cost_per_pack)).toEqual([17.5])
  })

  test('the cost is unknown when a unit used has no price', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([
        { photos: 4, outcome: 'completed', ms: 10000, usage: { photoroom_calls: 4 } },
      ])
      return report({ prices: { openai_calls: 1 } })
    })

    expect(rows.map(({ cost_per_pack }) => cost_per_pack)).toEqual([null])
  })

  test('counts only the packs recorded since the date given', async () => {
    const rows = await rollBackAfter(db, async () => {
      await seedMetrics([{ photos: 4, outcome: 'completed', ms: 10000 }])
      await db.query(
        `update public.vehicle_pack_metrics set recorded_at = now() - interval '2 days'`,
      )
      await db.query(
        `insert into public.vehicle_pack_metrics (photo_count, outcome, duration_ms)
        values (4, 'completed', 20000)`,
      )
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
      return report({ since })
    })

    expect(rows).toEqual([expect.objectContaining({ photo_count: 4, packs: 1, median_s: 20 })])
  })
})

describe('access', () => {
  test('clients read nothing and cannot run the report', async () => {
    const answers = [
      await actors.userA.client.from('vehicle_pack_metrics').select(),
      await actors.anonymous.from('vehicle_pack_metrics').select(),
      await actors.userA.client.rpc('vehicle_pack_report', {
        since: '2000-01-01',
        median_target_s: 15,
        p95_target_s: 30,
        prices: {},
      }),
    ]

    expect(answers.map(({ error }) => error?.code)).toEqual(Array(3).fill('42501'))
  })

  test('the service role only selects the metrics', async () => {
    const { rows } = await db.query(
      `select grantee, privilege
      from unnest(array['anon', 'authenticated', 'service_role']) as grantee,
        unnest(array['select', 'insert', 'update', 'delete', 'truncate']) as privilege
      where has_table_privilege(grantee, 'public.vehicle_pack_metrics', privilege)`,
    )
    expect(rows).toEqual([{ grantee: 'service_role', privilege: 'select' }])
  })

  test('RLS is on', async () => {
    const { rows } = await db.query(
      `select relrowsecurity from pg_class where oid = 'public.vehicle_pack_metrics'::regclass`,
    )
    expect(rows).toEqual([{ relrowsecurity: true }])
  })

  test.each([
    [REPORT, true],
    ['public.record_vehicle_pack_metrics()', false],
  ])('only the service role may execute %s', async (signature, serviceRole) => {
    const { rows } = await db.query<Record<string, boolean>>(
      `select
        has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
        has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
        has_function_privilege('service_role', $1::regprocedure, 'execute') as service_role`,
      [signature],
    )
    expect(rows).toEqual([{ anon: false, authenticated: false, service_role: serviceRole }])
  })

  test('the guard passes', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})
