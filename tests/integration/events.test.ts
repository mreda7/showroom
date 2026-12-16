import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'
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

/** Inserts an event as the owner of the table, created `age` ago (a Postgres interval). */
async function insertEvent(
  values: { name?: string; userId?: string | null; properties?: unknown; age?: string } = {},
): Promise<string> {
  const { name = 'signup_completed', userId = null, properties = {}, age = '0 seconds' } = values
  const { rows } = await db.query<{ id: string }>(
    `insert into public.events (name, user_id, reference, properties, created_at)
    values ($1, $2, $1 || ':' || gen_random_uuid(), $3, now() - $4::interval)
    returning id`,
    [name, userId, JSON.stringify(properties), age],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No event was inserted')
  return id
}

async function eventExists(id: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from public.events where id = $1', [id])
  return rows.length === 1
}

async function campaignOf(input: unknown): Promise<unknown> {
  const { rows } = await db.query<{ campaign: unknown }>(
    'select public.campaign_of($1::jsonb) as campaign',
    [JSON.stringify(input)],
  )
  return rows[0]?.campaign
}

describe('the table', () => {
  test('has the columns of an event', async () => {
    const { rows } = await db.query(
      `select column_name, data_type, is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'events' order by ordinal_position`,
    )
    expect(rows).toEqual([
      { column_name: 'id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'name', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'user_id', data_type: 'uuid', is_nullable: 'YES' },
      { column_name: 'reference', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'properties', data_type: 'jsonb', is_nullable: 'NO' },
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
    ])
  })

  test('accepts each step of the funnel, with or without a campaign', async () => {
    await rollBackAfter(db, async () => {
      for (const name of [
        'demo_completed',
        'signup_completed',
        'free_pack_generated',
        'checkout_started',
        'pack_purchased',
        'subscription_paid',
      ]) {
        expect(await eventExists(await insertEvent({ name }))).toBe(true)
      }
      const id = await insertEvent({ properties: { campaign: { utm_source: 'salon' } } })
      const { rows } = await db.query('select properties from public.events where id = $1', [id])
      expect(rows).toEqual([{ properties: { campaign: { utm_source: 'salon' } } }])
    })
  })

  test('refuses an unknown step', async () => {
    await expect(
      rollBackAfter(db, () => insertEvent({ name: 'page_viewed' })),
    ).rejects.toMatchObject({ code: '23514' })
  })

  test.each([
    ['another key', { email: 'owner@example.test' }],
    ['another key with the campaign', { campaign: { utm_source: 'salon' }, ip: '192.0.2.1' }],
    ['an invalid campaign', { campaign: { utm_source: 'Salon' } }],
    ['a campaign with another key', { campaign: { utm_source: 'salon', gclid: 'abc' } }],
    ['an empty campaign', { campaign: {} }],
    ['a null campaign', { campaign: null }],
    ['a list', ['campaign']],
  ])('refuses properties with %s', async (_case, properties) => {
    await expect(rollBackAfter(db, () => insertEvent({ properties }))).rejects.toMatchObject({
      code: expect.stringMatching(/^(23514|22023)$/) as string,
    })
  })

  // A valid campaign is always smaller: the limit only guards against a later change of the rule.
  test('limits properties to 512 bytes', async () => {
    const { rows: checks } = await db.query<{ definition: string }>(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = 'public.events'::regclass and contype = 'c'`,
    )
    expect(checks.map(({ definition }) => definition).join(' ')).toMatch(
      /pg_column_size\(properties\) <= 512/,
    )
  })

  test('a reference is recorded once', async () => {
    await expect(
      rollBackAfter(db, async () => {
        const insert = () =>
          db.query(
            `insert into public.events (name, reference) values ('demo_completed', 'demo_completed:1')`,
          )
        await insert()
        await insert()
      }),
    ).rejects.toMatchObject({ code: '23505' })
  })

  test.each(['signup_completed', 'free_pack_generated', 'subscription_paid'])(
    'an account has one %s at most',
    async (name) => {
      await expect(
        rollBackAfter(db, async () => {
          await insertEvent({ name, userId: actors.userA.id })
          await insertEvent({ name, userId: actors.userA.id })
        }),
      ).rejects.toMatchObject({ code: '23505' })
    },
  )

  test('an account may start several checkouts and buy several packs', async () => {
    await rollBackAfter(db, async () => {
      for (const name of ['checkout_started', 'pack_purchased']) {
        await insertEvent({ name, userId: actors.userA.id })
        await insertEvent({ name, userId: actors.userA.id })
      }
      const { rows } = await db.query<{ count: number }>(
        `select count(*)::int as count from public.events
        where user_id = $1 and name in ('checkout_started', 'pack_purchased')`,
        [actors.userA.id],
      )
      expect(rows).toEqual([{ count: 4 }])
    })
  })

  test('the events of a deleted account stay, without the account', async () => {
    const { data, error } = await actors.admin.auth.admin.createUser({
      email: newTestEmail(),
      password: crypto.randomUUID(),
      // Unverified: the account records no signup_completed of its own.
      email_confirm: false,
    })
    if (error) throw error
    const id = await insertEvent({
      userId: data.user.id,
      properties: { campaign: { utm_source: 'salon' } },
    })
    try {
      const deleted = await actors.admin.auth.admin.deleteUser(data.user.id)
      expect(deleted.error).toBeNull()

      const { rows } = await db.query<Record<string, unknown>>(
        'select user_id, properties from public.events where id = $1',
        [id],
      )
      expect(rows).toEqual([{ user_id: null, properties: { campaign: { utm_source: 'salon' } } }])
    } finally {
      await db.query('delete from public.events where id = $1', [id])
    }
  })
})

describe('campaign_of', () => {
  test.each<[string, unknown, unknown]>([
    [
      'valid values',
      { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'spring-2027.a_b' },
      { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'spring-2027.a_b' },
    ],
    [
      'uppercase, lowered',
      { utm_source: 'Salon', utm_medium: 'PRINT' },
      { utm_source: 'salon', utm_medium: 'print' },
    ],
    ['spaces around, trimmed', { utm_source: ' salon\t' }, { utm_source: 'salon' }],
    ['64 characters', { utm_source: 'a'.repeat(64) }, { utm_source: 'a'.repeat(64) }],
    ['65 characters', { utm_source: 'a'.repeat(65), utm_medium: 'print' }, { utm_medium: 'print' }],
    ['an @', { utm_source: 'owner@example.test', utm_medium: 'print' }, { utm_medium: 'print' }],
    ['a leading =', { utm_source: '=sum(1)', utm_medium: 'print' }, { utm_medium: 'print' }],
    ['a leading +', { utm_source: '+33', utm_medium: 'print' }, { utm_medium: 'print' }],
    ['a space inside', { utm_source: 'spring sale', utm_medium: 'print' }, { utm_medium: 'print' }],
    [
      'an address',
      { utm_source: 'https://example.test', utm_medium: 'print' },
      { utm_medium: 'print' },
    ],
    [
      'a control character',
      { utm_source: 'sale\u0007', utm_medium: 'print' },
      { utm_medium: 'print' },
    ],
    ['a number', { utm_source: 42, utm_medium: 'print' }, { utm_medium: 'print' }],
    ['an object', { utm_source: { a: 'b' }, utm_medium: 'print' }, { utm_medium: 'print' }],
    ['a null value', { utm_source: null, utm_medium: 'print' }, { utm_medium: 'print' }],
    [
      'unknown keys',
      {
        utm_source: 'salon',
        utm_term: 'used car',
        utm_content: 'banner',
        gclid: 'abc',
        source: 'x',
      },
      { utm_source: 'salon' },
    ],
    ['only invalid values', { utm_source: '@', utm_medium: '', utm_campaign: 'a b' }, null],
    ['an empty object', {}, null],
    ['a list', ['salon'], null],
    ['a string', 'salon', null],
    ['a JSON null', null, null],
  ])('%s', async (_case, input, expected) => {
    expect(await campaignOf(input)).toEqual(expected)
  })

  test('a SQL null gives null', async () => {
    const { rows } = await db.query('select public.campaign_of(null) as campaign')
    expect(rows).toEqual([{ campaign: null }])
  })

  test('an input of 1 MB does not raise', async () => {
    const big = 'a'.repeat(1024 * 1024)
    expect(
      await campaignOf({ utm_source: big, utm_medium: 'print', [big.slice(0, 1000)]: big }),
    ).toEqual({ utm_medium: 'print' })
  })

  test('is immutable, with an empty search path', async () => {
    const { rows } = await db.query(
      `select provolatile, proconfig from pg_proc where oid = 'public.campaign_of(jsonb)'::regprocedure`,
    )
    expect(rows).toEqual([{ provolatile: 'i', proconfig: ['search_path=""'] }])
  })
})

describe('the purge', () => {
  test('deletes the events older than 13 months, and keeps the others', async () => {
    await rollBackAfter(db, async () => {
      const old = await insertEvent({ age: '13 months 1 day' })
      const recent = await insertEvent({ age: '13 months - 1 day' })

      await db.query('select public.purge_events()')

      expect(await eventExists(old)).toBe(false)
      expect(await eventExists(recent)).toBe(true)
    })
  })

  test('runs every day, in SQL only', async () => {
    const { rows } = await db.query(
      `select schedule, command from cron.job where jobname = 'purge-events'`,
    )
    expect(rows).toEqual([
      {
        schedule: expect.stringMatching(/^\d+ \d+ \* \* \*$/) as string,
        command: 'select public.purge_events()',
      },
    ])
  })
})

describe('access', () => {
  const ROW = () => ({ name: 'demo_completed', reference: `demo_completed:${crypto.randomUUID()}` })

  test.each([
    ['the visitor', () => actors.anonymous],
    ['a user', () => actors.userA.client],
  ])('%s cannot select, insert, update or delete', async (_case, client) => {
    const id = await insertEvent({ userId: actors.userA.id, name: 'checkout_started' })
    try {
      const table = () => client().from('events')
      const answers = [
        await table().select(),
        await table().insert(ROW()),
        await table().update({ name: 'pack_purchased' }).eq('id', id),
        await table().delete().eq('id', id),
      ]

      expect(answers.map(({ error }) => error?.code)).toEqual(Array(4).fill('42501'))
      expect(await eventExists(id)).toBe(true)
    } finally {
      await db.query('delete from public.events where id = $1', [id])
    }
  })

  test('the service role reads, and cannot write', async () => {
    const id = await insertEvent({ name: 'checkout_started' })
    try {
      const table = () => actors.admin.from('events')
      const read = await table().select('id').eq('id', id)
      const writes = [
        await table().insert(ROW()),
        await table().update({ name: 'pack_purchased' }).eq('id', id),
        await table().delete().eq('id', id),
      ]

      expect(read).toMatchObject({ error: null, data: [{ id }] })
      expect(writes.map(({ error }) => error?.code)).toEqual(Array(3).fill('42501'))
      expect(await eventExists(id)).toBe(true)
    } finally {
      await db.query('delete from public.events where id = $1', [id])
    }
  })

  test('the service role only selects; RLS is on, without policy', async () => {
    const { rows } = await db.query(
      `select grantee, privilege
      from unnest(array['anon', 'authenticated', 'service_role']) as grantee,
        unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as privilege
      where has_table_privilege(grantee, 'public.events', privilege)`,
    )
    expect(rows).toEqual([{ grantee: 'service_role', privilege: 'select' }])
    const { rows: security } = await db.query(
      `select relrowsecurity,
        (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'events') as policies
      from pg_class where oid = 'public.events'::regclass`,
    )
    expect(security).toEqual([{ relrowsecurity: true, policies: 0 }])
  })

  test.each(['public.campaign_of(jsonb)', 'public.purge_events()'])(
    'no client may execute %s',
    async (signature) => {
      const { rows } = await db.query(
        `select
          has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
          has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated`,
        [signature],
      )
      expect(rows).toEqual([{ anon: false, authenticated: false }])
    },
  )

  test('the guard passes', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})
