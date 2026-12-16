import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { newTestEmail } from './support/sweep'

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

// A made-up period, far from any other event of the database. Campaigns, windows and counts are
// made up too.
const SINCE = '2090-03-01T00:00:00Z'
const UNTIL = '2090-04-01T00:00:00Z'
const SALON = { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'stand-b12' }
const NEWS = { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'winter' }

type Campaign = typeof SALON

/** An account with the campaign of its creation, inserted as `postgres`: unconfirmed, no event. */
async function insertAccount(campaign: Campaign | null): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.users (id, email, raw_user_meta_data)
    values (gen_random_uuid(), $1, $2)
    returning id`,
    [newTestEmail(), JSON.stringify(campaign ? { utm: campaign } : {})],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No user was inserted')
  return id
}

/** An event at `at`, as its trigger would write it. */
async function record(
  name: string,
  at: string,
  values: { userId?: string; campaign?: Campaign } = {},
) {
  await db.query(
    `insert into public.events (name, user_id, reference, properties, created_at)
    values ($1, $2, $1 || ':' || gen_random_uuid(), $3, $4)`,
    [
      name,
      values.userId ?? null,
      JSON.stringify(values.campaign ? { campaign: values.campaign } : {}),
      at,
    ],
  )
}

/** An account that signed up at `at`, then reached each step after the given number of hours. */
async function account(
  campaign: Campaign | null,
  at: string,
  steps: [name: string, hours: number][] = [],
): Promise<string> {
  const id = await insertAccount(campaign)
  await record('signup_completed', at, { userId: id })
  for (const [name, hours] of steps) {
    const when = new Date(Date.parse(at) + hours * 3_600_000).toISOString()
    await record(name, when, { userId: id })
  }
  return id
}

async function report(
  since = SINCE,
  until = UNTIL,
  within: string | null = null,
): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query<Record<string, unknown>>(
    'select * from public.funnel_report($1, $2, $3::interval)',
    [since, until, within],
  )
  return rows
}

/** The known set: two campaigns and accounts without campaign. */
async function insertKnownSet() {
  // Demos: 4 from the salon, 1 without campaign, and 1 before the period.
  for (let i = 0; i < 4; i++)
    await record('demo_completed', '2090-03-02T10:00:00Z', { campaign: SALON })
  await record('demo_completed', '2090-03-03T10:00:00Z')
  await record('demo_completed', '2090-02-28T23:59:59Z', { campaign: SALON })

  // Salon: 2 accounts in the period. The first buys twice after two checkouts; the second pays a
  // subscription 3 days after its sign-up.
  await account(SALON, '2090-03-05T09:00:00Z', [
    ['free_pack_generated', 1],
    ['checkout_started', 2],
    ['checkout_started', 3],
    ['pack_purchased', 4],
    ['pack_purchased', 30],
  ])
  await account(SALON, '2090-03-06T09:00:00Z', [
    ['free_pack_generated', 2],
    ['checkout_started', 70],
    ['subscription_paid', 72],
  ])
  // Before the period: not in the cohort, even with a step in the period.
  await account(SALON, '2090-02-27T09:00:00Z', [['free_pack_generated', 72]])

  // Newsletter: 1 account that starts a checkout without a free pack.
  await account(NEWS, '2090-03-10T09:00:00Z', [['checkout_started', 1]])

  // Without campaign: 2 accounts, one with its free pack.
  await account(null, '2090-03-11T09:00:00Z', [['free_pack_generated', 5]])
  await account(null, '2090-03-12T09:00:00Z')
}

const ZERO = {
  demo_completed: '0',
  signup_completed: '0',
  free_pack_generated: '0',
  checkout_started: '0',
  pack_purchased: '0',
  subscription_paid: '0',
  paid: '0',
  signup_completed_conversion: null,
  free_pack_generated_conversion: null,
  checkout_started_conversion: null,
  pack_purchased_conversion: null,
  subscription_paid_conversion: null,
  paid_conversion: null,
}

describe('the report', () => {
  test('gives the count and the conversion of each step, per campaign', async () => {
    await rollBackAfter(db, async () => {
      await insertKnownSet()

      expect(await report()).toEqual([
        {
          ...ZERO,
          ...NEWS,
          signup_completed: '1',
          checkout_started: '1',
          // No demo and no free pack: no ratio.
          free_pack_generated_conversion: '0.0000',
          pack_purchased_conversion: '0.0000',
          subscription_paid_conversion: '0.0000',
          paid_conversion: '0.0000',
        },
        {
          ...SALON,
          demo_completed: '4',
          signup_completed: '2',
          free_pack_generated: '2',
          checkout_started: '2',
          pack_purchased: '1',
          subscription_paid: '1',
          paid: '2',
          signup_completed_conversion: '0.5000',
          free_pack_generated_conversion: '1.0000',
          checkout_started_conversion: '1.0000',
          pack_purchased_conversion: '0.5000',
          subscription_paid_conversion: '0.5000',
          paid_conversion: '1.0000',
        },
        {
          ...ZERO,
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          demo_completed: '1',
          signup_completed: '2',
          free_pack_generated: '1',
          // A ratio of counts: it may exceed 1.
          signup_completed_conversion: '2.0000',
          free_pack_generated_conversion: '0.5000',
          checkout_started_conversion: '0.0000',
        },
      ])
    })
  })

  test('within a window, a step reached later is not counted', async () => {
    await rollBackAfter(db, async () => {
      await insertKnownSet()

      const salon = (await report(SINCE, UNTIL, '36 hours')).find(
        (row) => row.utm_campaign === SALON.utm_campaign,
      )
      expect(salon).toMatchObject({
        signup_completed: '2',
        free_pack_generated: '2',
        checkout_started: '1',
        pack_purchased: '1',
        subscription_paid: '0',
        paid: '1',
        checkout_started_conversion: '0.5000',
        paid_conversion: '1.0000',
      })
    })
  })

  test('a deleted account is not counted', async () => {
    await rollBackAfter(db, async () => {
      const id = await account(NEWS, '2090-03-10T09:00:00Z', [['free_pack_generated', 1]])
      await account(NEWS, '2090-03-11T09:00:00Z')
      await db.query('delete from auth.users where id = $1', [id])

      expect(await report()).toEqual([
        { ...ZERO, ...NEWS, signup_completed: '1', free_pack_generated_conversion: '0.0000' },
      ])
    })
  })

  test('an empty period gives no row', async () => {
    await rollBackAfter(db, async () => {
      await insertKnownSet()
      expect(await report('2089-01-01T00:00:00Z', '2089-02-01T00:00:00Z')).toEqual([])
    })
  })

  test('is static SQL, stable and security invoker, with an empty search path', async () => {
    const { rows } = await db.query(
      `select prolang = (select oid from pg_language where lanname = 'sql') as sql,
        provolatile, prosecdef, proconfig, position('execute' in lower(prosrc)) = 0 as static
      from pg_proc where oid = 'public.funnel_report(timestamptz, timestamptz, interval)'::regprocedure`,
    )
    expect(rows).toEqual([
      {
        sql: true,
        provolatile: 's',
        prosecdef: false,
        proconfig: ['search_path=""'],
        static: true,
      },
    ])
  })
})

describe('access', () => {
  const ARGS = { since: SINCE, until: UNTIL }

  test.each([
    ['the visitor', () => actors.anonymous],
    ['a user', () => actors.userA.client],
  ])('%s cannot run it', async (_case, client) => {
    const { error } = await client().rpc('funnel_report', ARGS)
    expect(error?.code).toBe('42501')
  })

  test('the service role runs it', async () => {
    const { error, data } = await actors.admin.rpc('funnel_report', ARGS)
    expect(error).toBeNull()
    expect(data).toEqual([])
  })

  test('only the service role may execute it', async () => {
    const { rows } = await db.query(
      `select role from unnest(array['anon', 'authenticated', 'service_role']) as role
      where has_function_privilege(role,
        'public.funnel_report(timestamptz, timestamptz, interval)', 'execute')`,
    )
    expect(rows).toEqual([{ role: 'service_role' }])
  })
})
