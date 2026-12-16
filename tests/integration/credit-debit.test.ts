import type { PostgrestError, SupabaseClient, User } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { newTestEmail } from './support/sweep'

interface Entry {
  id: string
  user_id: string | null
  amount: number
  source: string
  reason: string
  expires_at: string | null
  reference: string
  vehicle_id: string | null
  created_at: string
}

interface Balance {
  user_id: string
  balance: number
  subscription: number
  trial: number
  purchase: number
}

interface Answer {
  data: Entry | null
  error: PostgrestError | null
}

let db: Client
let actors: TestActors
const createdIds: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  for (const id of createdIds) await actors.admin.auth.admin.deleteUser(id)
  await actors.cleanup()
  await db.end()
})

/** A confirmed user starts with 1 trial credit; an unconfirmed one with nothing. */
async function createUser(confirmed = true): Promise<User> {
  const { data, error } = await actors.admin.auth.admin.createUser({
    email: newTestEmail(),
    password: crypto.randomUUID(),
    email_confirm: confirmed,
  })
  if (error) throw error
  createdIds.push(data.user.id)
  return data.user
}

/** Inserts a grant as `postgres`. `expiresIn` is in milliseconds; omitted, it never expires. */
async function grant(
  userId: string,
  source: 'subscription' | 'purchase',
  options: { amount?: number; expiresIn?: number } = {},
): Promise<string | null> {
  const { rows } = await db.query<{ expires_at: Date | null }>(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference, expires_at)
    values ($1, $2, $3, 'grant', $4, now() + $5 * interval '1 millisecond')
    returning expires_at`,
    [userId, options.amount ?? 1, source, `${source}:${crypto.randomUUID()}`, options.expiresIn],
  )
  const expiresAt = rows[0]?.expires_at
  return expiresAt ? expiresAt.toISOString() : null
}

/** A debit names a vehicle that exists. A vehicle that exists already keeps its owner. */
async function createVehicle(ownerId: string, vehicle: string) {
  await db.query(
    `insert into public.vehicles (id, user_id, idempotency_key, specs, original_photos)
    values ($2, $1, gen_random_uuid(), '{}', array['test'])
    on conflict (id) do nothing`,
    [ownerId, vehicle],
  )
}

async function debit(
  ownerId: string | null,
  vehicle: string | null,
  photoCount: number | null,
  client: SupabaseClient = actors.admin,
): Promise<Answer> {
  if (ownerId && vehicle) await createVehicle(ownerId, vehicle)
  const { data, error } = await client.rpc('debit_credit', {
    owner_id: ownerId,
    vehicle,
    photo_count: photoCount,
  })
  return { data: data as Entry | null, error }
}

async function refund(vehicle: string, client: SupabaseClient = actors.admin): Promise<Answer> {
  const { data, error } = await client.rpc('refund_credit', { vehicle })
  return { data: data as Entry | null, error }
}

/** What is really stored, whatever RLS says, in the shape that the API returns. */
async function readEntries(userId: string): Promise<Entry[]> {
  const { rows } = await db.query<Entry>(
    `select id, user_id, amount, source, reason, expires_at, reference, vehicle_id, created_at
    from public.credit_ledger where user_id = $1 order by created_at, reference`,
    [userId],
  )
  return rows.map((row) => ({
    ...row,
    expires_at: row.expires_at && new Date(row.expires_at).toISOString(),
    created_at: new Date(row.created_at).toISOString(),
  }))
}

async function readEntriesOf(vehicle: string): Promise<Entry[]> {
  const { rows } = await db.query<{ user_id: string }>(
    'select distinct user_id from public.credit_ledger where vehicle_id = $1',
    [vehicle],
  )
  const entries = await Promise.all(rows.map(({ user_id }) => readEntries(user_id)))
  return entries.flat().filter((entry) => entry.vehicle_id === vehicle)
}

async function readBalance(userId: string): Promise<Balance | undefined> {
  const { rows } = await db.query<Balance>(
    'select * from public.credit_balances where user_id = $1',
    [userId],
  )
  return rows[0]
}

/** Dates of the API and of `pg` compared as instants. */
function normalize(entry: Entry | null): Entry | null {
  if (!entry) return entry
  return {
    ...entry,
    expires_at: entry.expires_at && new Date(entry.expires_at).toISOString(),
    created_at: new Date(entry.created_at).toISOString(),
  }
}

const debitOf = (userId: string, vehicle: string, source: string, expiresAt: string | null) => ({
  id: expect.any(String) as string,
  user_id: userId,
  amount: -1,
  source,
  reason: 'debit',
  expires_at: expiresAt,
  reference: `debit:${vehicle}`,
  vehicle_id: vehicle,
  created_at: expect.any(String) as string,
})

const refundOf = (debitEntry: Entry) => ({
  ...debitEntry,
  id: expect.any(String) as string,
  amount: 1,
  reason: 'refund',
  reference: `refund:${debitEntry.vehicle_id ?? ''}`,
  created_at: expect.any(String) as string,
})

function expectError(answer: Answer, code: string, message: string): void {
  expect(answer.data).toBeNull()
  expect(answer.error).toMatchObject({ code, message })
}

describe('debit_credit', () => {
  test.each([1, 4, 5, 6])(
    'a debit of %i photos writes one entry of -1 from the consumed bucket and returns it',
    async (photos) => {
      const user = await createUser(false)
      const expiresAt = await grant(user.id, 'purchase', { expiresIn: 3_600_000 })
      const vehicle = crypto.randomUUID()

      const answer = await debit(user.id, vehicle, photos)

      expect(answer.error).toBeNull()
      const entries = await readEntries(user.id)
      expect(entries).toHaveLength(2)
      expect(entries[1]).toEqual(debitOf(user.id, vehicle, 'purchase', expiresAt))
      expect(normalize(answer.data)).toEqual(entries[1])
      expect(await readBalance(user.id)).toMatchObject({ balance: 0, purchase: 0 })
    },
  )

  test('two parallel debits on the last credit: one succeeds, the other has no credit', async () => {
    const user = await createUser()

    const answers = await Promise.all([
      debit(user.id, crypto.randomUUID(), 1),
      debit(user.id, crypto.randomUUID(), 1),
    ])

    const succeeded = answers.filter((answer) => answer.error === null)
    const failed = answers.filter((answer) => answer.error !== null)
    expect(succeeded).toHaveLength(1)
    expect(failed).toHaveLength(1)
    expectError(failed[0] as Answer, 'P0001', 'no_credit')
    expect(await readBalance(user.id)).toMatchObject({ balance: 0, trial: 0 })
    expect((await readEntries(user.id)).filter((entry) => entry.reason === 'debit')).toHaveLength(1)
  })

  test('a vehicle already debited returns the same entry, in sequence, in parallel and after a refund', async () => {
    const user = await createUser()
    await grant(user.id, 'purchase', { amount: 5 })
    const vehicle = crypto.randomUUID()

    const first = await debit(user.id, vehicle, 1)
    expect(first.error).toBeNull()
    const again = await debit(user.id, vehicle, 1)
    expect(again).toEqual(first)

    const parallelVehicle = crypto.randomUUID()
    const parallel = await Promise.all([
      debit(user.id, parallelVehicle, 1),
      debit(user.id, parallelVehicle, 1),
    ])
    expect(parallel[0].error).toBeNull()
    expect(parallel[1]).toEqual(parallel[0])

    expect((await refund(vehicle)).error).toBeNull()
    const afterRefund = await debit(user.id, vehicle, 1)
    expect(afterRefund).toEqual(first)

    const debits = (await readEntries(user.id)).filter((entry) => entry.reason === 'debit')
    expect(debits.map((entry) => entry.reference).sort()).toEqual(
      [`debit:${vehicle}`, `debit:${parallelVehicle}`].sort(),
    )
    expect(await readBalance(user.id)).toMatchObject({ balance: 5 })
  })

  test('a vehicle debited for user A cannot be debited for user B', async () => {
    const userA = await createUser()
    const userB = await createUser()
    const vehicle = crypto.randomUUID()
    expect((await debit(userA.id, vehicle, 1)).error).toBeNull()
    const before = [await readEntries(userA.id), await readEntries(userB.id)]

    const answer = await debit(userB.id, vehicle, 1)

    expectError(answer, '22023', 'invalid_argument')
    expect([await readEntries(userA.id), await readEntries(userB.id)]).toEqual(before)
  })

  test('debits consume subscription, then trial, then purchase', async () => {
    const user = await createUser()
    await grant(user.id, 'purchase')
    await grant(user.id, 'subscription', { expiresIn: 3_600_000 })

    const sources: string[] = []
    for (let i = 0; i < 3; i++) {
      const answer = await debit(user.id, crypto.randomUUID(), 4)
      expect(answer.error).toBeNull()
      sources.push(answer.data?.source ?? '')
    }

    expect(sources).toEqual(['subscription', 'trial', 'purchase'])
    expect(await readBalance(user.id)).toMatchObject({ balance: 0 })
  })

  test('within one source, the bucket expiring first is consumed first, the never-expiring last', async () => {
    const user = await createUser(false)
    const never = await grant(user.id, 'purchase')
    const later = await grant(user.id, 'purchase', { expiresIn: 7_200_000 })
    const sooner = await grant(user.id, 'purchase', { expiresIn: 3_600_000 })

    const consumed: (string | null)[] = []
    for (let i = 0; i < 3; i++) {
      const answer = await debit(user.id, crypto.randomUUID(), 2)
      expect(answer.error).toBeNull()
      consumed.push(normalize(answer.data)?.expires_at ?? null)
    }

    expect(consumed).toEqual([sooner, later, never])
  })

  test.each([5, 6])(
    'a debit of %i photos consumes the purchase credit and leaves the trial',
    async (photos) => {
      const user = await createUser()
      await grant(user.id, 'purchase')

      const answer = await debit(user.id, crypto.randomUUID(), photos)

      expect(answer.error).toBeNull()
      expect(answer.data?.source).toBe('purchase')
      expect(await readBalance(user.id)).toMatchObject({ balance: 1, trial: 1, purchase: 0 })
    },
  )

  test.each([5, 6])('with only a trial credit, a debit of %i photos is refused', async (photos) => {
    const user = await createUser()
    const before = await readEntries(user.id)

    const answer = await debit(user.id, crypto.randomUUID(), photos)

    expectError(answer, 'P0001', 'photo_limit')
    expect(await readEntries(user.id)).toEqual(before)
  })

  test('with only a trial credit, a debit of 4 photos consumes it', async () => {
    const user = await createUser()

    const answer = await debit(user.id, crypto.randomUUID(), 4)

    expect(answer.error).toBeNull()
    expect(answer.data?.source).toBe('trial')
    expect(await readBalance(user.id)).toMatchObject({ balance: 0, trial: 0 })
  })

  test.each([
    ['no credit', () => Promise.resolve(), false],
    [
      'all used',
      async (user: User) => {
        expect((await debit(user.id, crypto.randomUUID(), 1)).error).toBeNull()
      },
      true,
    ],
    [
      'all expired',
      async (user: User) => {
        await grant(user.id, 'purchase', { amount: 3, expiresIn: -60_000 })
        await grant(user.id, 'subscription', { expiresIn: -1 })
      },
      false,
    ],
  ])('with %s, a debit is refused', async (_, setUp, confirmed) => {
    const user = await createUser(confirmed)
    await setUp(user)
    const before = await readEntries(user.id)

    const answer = await debit(user.id, crypto.randomUUID(), 1)

    expectError(answer, 'P0001', 'no_credit')
    expect(await readEntries(user.id)).toEqual(before)
  })

  test.each<[string, (user: User) => [string | null, string | null, number | null], string]>([
    ['a null photo count', (user) => [user.id, crypto.randomUUID(), null], 'invalid_photo_count'],
    ['0 photos', (user) => [user.id, crypto.randomUUID(), 0], 'invalid_photo_count'],
    ['7 photos', (user) => [user.id, crypto.randomUUID(), 7], 'invalid_photo_count'],
    ['a null user', () => [null, crypto.randomUUID(), 1], 'invalid_argument'],
    ['a null vehicle', (user) => [user.id, null, 1], 'invalid_argument'],
  ])('a debit with %s is refused', async (_, args, message) => {
    const user = await createUser()
    await grant(user.id, 'purchase')
    const before = await readEntries(user.id)
    const { rows: count } = await db.query('select count(*)::int as n from public.credit_ledger')

    const answer = await debit(...args(user))

    expectError(answer, '22023', message)
    expect(await readEntries(user.id)).toEqual(before)
    expect((await db.query('select count(*)::int as n from public.credit_ledger')).rows).toEqual(
      count,
    )
  })

  test('a caller that fails after the debit in the same transaction leaves no debit', async () => {
    const user = await createUser()
    const vehicle = crypto.randomUUID()
    const before = await readEntries(user.id)

    await expect(
      rollBackAfter(db, async () => {
        await createVehicle(user.id, vehicle)
        await db.query('set local role service_role')
        const { rows } = await db.query<{ reference: string }>(
          'select (public.debit_credit($1, $2, 1)).reference',
          [user.id, vehicle],
        )
        expect(rows).toEqual([{ reference: `debit:${vehicle}` }])
        throw new Error('the caller failed')
      }),
    ).rejects.toThrow('the caller failed')

    expect(await readEntries(user.id)).toEqual(before)
    expect(await readBalance(user.id)).toMatchObject({ balance: 1, trial: 1 })
  })
})

describe('refund_credit', () => {
  test('a refund writes +1 to the source and expiry of the debit, and returns it', async () => {
    const user = await createUser(false)
    const expiresAt = await grant(user.id, 'subscription', { expiresIn: 3_600_000 })
    const vehicle = crypto.randomUUID()
    const debited = await debit(user.id, vehicle, 3)
    expect(debited.error).toBeNull()

    const answer = await refund(vehicle)

    expect(answer.error).toBeNull()
    const entries = await readEntries(user.id)
    expect(entries).toHaveLength(3)
    const debitEntry = entries[1] as Entry
    expect(debitEntry).toEqual(debitOf(user.id, vehicle, 'subscription', expiresAt))
    expect(entries[2]).toEqual(refundOf(debitEntry))
    expect(normalize(answer.data)).toEqual(entries[2])
    expect(await readBalance(user.id)).toMatchObject({ balance: 1, subscription: 1 })
  })

  test('a refund called again, in sequence or in parallel, exists once and is always returned', async () => {
    const user = await createUser()
    await grant(user.id, 'purchase')
    const sequential = crypto.randomUUID()
    const parallel = crypto.randomUUID()
    expect((await debit(user.id, sequential, 1)).error).toBeNull()
    expect((await debit(user.id, parallel, 1)).error).toBeNull()

    const first = await refund(sequential)
    const second = await refund(sequential)
    const both = await Promise.all([refund(parallel), refund(parallel)])

    expect(first.error).toBeNull()
    expect(second).toEqual(first)
    expect(both[0].error).toBeNull()
    expect(both[1]).toEqual(both[0])
    const refunds = (await readEntries(user.id)).filter((entry) => entry.reason === 'refund')
    expect(refunds.map((entry) => entry.reference).sort()).toEqual(
      [`refund:${sequential}`, `refund:${parallel}`].sort(),
    )
    expect(await readBalance(user.id)).toMatchObject({ balance: 2 })
  })

  test('a refund to a bucket expired since keeps its expiry and does not raise the balance', async () => {
    const user = await createUser(false)
    await grant(user.id, 'purchase')
    const expiresAt = await grant(user.id, 'subscription', { expiresIn: 1_500 })
    const vehicle = crypto.randomUUID()
    const debited = await debit(user.id, vehicle, 1)
    expect(debited.data?.source).toBe('subscription')
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect(await readBalance(user.id)).toMatchObject({ balance: 1, purchase: 1 })

    const answer = await refund(vehicle)

    expect(answer.error).toBeNull()
    expect(normalize(answer.data)).toMatchObject({ source: 'subscription', expires_at: expiresAt })
    expect(await readBalance(user.id)).toMatchObject({ balance: 1, subscription: 0, purchase: 1 })
  })

  test('a refund of a vehicle with no debit is refused', async () => {
    const vehicle = crypto.randomUUID()

    const answer = await refund(vehicle)

    expectError(answer, 'P0002', 'no_debit')
    expect(await readEntriesOf(vehicle)).toEqual([])
    const { rows } = await db.query(
      'select count(*)::int as n from public.credit_ledger where reference = $1',
      [`refund:${vehicle}`],
    )
    expect(rows).toEqual([{ n: 0 }])
  })
})

describe('access', () => {
  test('clients cannot call either function, and service_role can', async () => {
    const user = await createUser()
    await grant(user.id, 'purchase')
    const vehicle = crypto.randomUUID()
    expect((await debit(user.id, vehicle, 1)).error).toBeNull()
    const before = await readEntries(user.id)

    const answers: Answer[] = []
    for (const client of [actors.userA.client, actors.anonymous]) {
      answers.push(await debit(user.id, crypto.randomUUID(), 1, client))
      answers.push(await debit(actors.userA.id, crypto.randomUUID(), 1, client))
      answers.push(await refund(vehicle, client))
    }

    expect(answers.map(({ error }) => error?.code)).toEqual(Array(6).fill('42501'))
    expect(await readEntries(user.id)).toEqual(before)
    expect(await readEntries(actors.userA.id)).toHaveLength(1)
    const { rows } = await db.query(
      `select role,
        has_function_privilege(role, 'public.debit_credit(uuid, uuid, integer)', 'execute') as debit,
        has_function_privilege(role, 'public.refund_credit(uuid)', 'execute') as refund
      from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    )
    expect(rows).toEqual([
      { role: 'anon', debit: false, refund: false },
      { role: 'authenticated', debit: false, refund: false },
      { role: 'service_role', debit: true, refund: true },
    ])
  })
})
