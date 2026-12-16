import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { handleDelete, type Store } from '../../supabase/functions/delete-vehicle/delete.ts'
import { createTestActors, type TestActors, type TestUser } from './support/actors'
import { openDatabase } from './support/database'
import { findUnsafeObjects } from './support/guard'

const FUNCTION = 'delete-vehicle'
const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

type Status = 'processing' | 'completed' | 'failed'

interface Seeded {
  id: string
  key: string
  originals: string[]
  outputs: string[]
}

interface Answer {
  status: number
  body: unknown
}

let db: Client
let actors: TestActors

async function store(bucket: string, path: string) {
  const { error } = await actors.admin.storage
    .from(bucket)
    .upload(path, JPEG, { contentType: 'image/jpeg', upsert: true })
  if (error) throw error
}

/**
 * A vehicle of `user` with its files stored, its debit, its prefill and a task, inserted as the owner
 * of the tables. `originals`: names already stored, shared with another vehicle.
 */
async function seedVehicle(
  user: TestUser,
  options: { status?: Status; originals?: string[] } = {},
): Promise<Seeded> {
  const { status = 'completed' } = options
  const id = crypto.randomUUID()
  const key = crypto.randomUUID()
  const originals = options.originals ?? [
    `${user.id}/${key}/${crypto.randomUUID()}`,
    `${user.id}/${key}/${crypto.randomUUID()}`,
  ]
  // One output that the row does not list, as a runner that stopped midway.
  const outputs = [`${user.id}/${id}/0.jpg`, `${user.id}/${id}/1.jpg`, `${user.id}/${id}/extra.jpg`]
  if (!options.originals) for (const path of originals) await store(RAW, path)
  for (const path of outputs) await store(OUTPUTS, path)
  await db.query(
    `insert into public.vehicles
      (id, user_id, idempotency_key, title, specs, original_photos, generated_photos, status,
        photos_expire_at)
    values ($1, $2, $3, 'Peugeot 308', '{"year": 2019}', $4, $5, $6,
      ${status === 'completed' ? `now() + interval '60 days'` : 'null'})`,
    [id, user.id, key, originals, status === 'completed' ? outputs.slice(0, 2) : [], status],
  )
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference, vehicle_id)
    values ($1, -1, 'trial', 'debit', $2, $3)`,
    [user.id, `vehicle:${id}`, id],
  )
  await db.query(
    `insert into public.vehicle_prefills (user_id, draft_id, status, make_model)
    values ($1, $2, 'succeeded', 'Peugeot 308')`,
    [user.id, key],
  )
  await db.query(
    `insert into public.vehicle_pack_tasks (vehicle_id, kind) values ($1, 'listing')
    on conflict do nothing`,
    [id],
  )
  return { id, key, originals, outputs }
}

async function exists(bucket: string, path: string): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from storage.objects where bucket_id = $1 and name = $2',
    [bucket, path],
  )
  return rows.length === 1
}

async function count(sql: string, values: unknown[]): Promise<number> {
  const { rows } = await db.query<{ count: string }>(sql, values)
  return Number(rows[0]?.count ?? 0)
}

const vehicleExists = async (id: string) =>
  (await count('select count(*) from public.vehicles where id = $1', [id])) === 1

const prefillExists = async (userId: string, key: string) =>
  (await count(
    'select count(*) from public.vehicle_prefills where user_id = $1 and draft_id = $2',
    [userId, key],
  )) === 1

/** Everything that deleting `vehicle` may change, to compare before and after. */
async function snapshot(user: TestUser, vehicle: Seeded) {
  const files = await Promise.all([
    ...vehicle.originals.map((path) => exists(RAW, path)),
    ...vehicle.outputs.map((path) => exists(OUTPUTS, path)),
  ])
  return {
    row: await vehicleExists(vehicle.id),
    files,
    prefill: await prefillExists(user.id, vehicle.key),
    tasks: await count('select count(*) from public.vehicle_pack_tasks where vehicle_id = $1', [
      vehicle.id,
    ]),
    ledger: await ledgerOf(user.id),
  }
}

async function ledgerOf(userId: string) {
  const { rows } = await db.query<{ entries: string; total: string | null }>(
    'select count(*) as entries, sum(amount) as total from public.credit_ledger where user_id = $1',
    [userId],
  )
  const balance = await db.query<{ balance: number }>(
    'select balance from public.credit_balances where user_id = $1',
    [userId],
  )
  return {
    entries: Number(rows[0]?.entries),
    total: Number(rows[0]?.total),
    balance: balance.rows[0]?.balance ?? 0,
  }
}

async function remove(client: SupabaseClient, body: unknown): Promise<Answer> {
  const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
    body: body as Record<string, unknown>,
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

/** Every file of the test users, in both buckets. */
async function clearFiles() {
  for (const bucket of [RAW, OUTPUTS]) {
    const { rows } = await db.query<{ name: string }>(
      `select name from storage.objects
      where bucket_id = $1 and (storage.foldername(name))[1] = any($2)`,
      [bucket, [actors.userA.id, actors.userB.id]],
    )
    if (rows.length === 0) continue
    const { error } = await actors.admin.storage.from(bucket).remove(rows.map(({ name }) => name))
    if (error) throw error
  }
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await clearFiles()
  await actors.cleanup()
  await db.end()
})

describe('deleting a vehicle', () => {
  test('removes its files, its row, its prefill and its tasks', async () => {
    const vehicle = await seedVehicle(actors.userA)

    expect(await remove(actors.userA.client, { vehicleId: vehicle.id })).toEqual({
      status: 200,
      body: { deleted: vehicle.id },
    })

    for (const path of vehicle.originals) expect(await exists(RAW, path)).toBe(false)
    for (const path of vehicle.outputs) expect(await exists(OUTPUTS, path)).toBe(false)
    expect(await vehicleExists(vehicle.id)).toBe(false)
    expect(await prefillExists(actors.userA.id, vehicle.key)).toBe(false)
    expect(
      await count('select count(*) from public.vehicle_pack_tasks where vehicle_id = $1', [
        vehicle.id,
      ]),
    ).toBe(0)
  })

  test('a failed vehicle is deleted too', async () => {
    const vehicle = await seedVehicle(actors.userA, { status: 'failed' })

    expect((await remove(actors.userA.client, { vehicleId: vehicle.id })).status).toBe(200)
    expect(await vehicleExists(vehicle.id)).toBe(false)
  })

  test('leaves the ledger unchanged, only without the link to the vehicle', async () => {
    const vehicle = await seedVehicle(actors.userA)
    const before = await ledgerOf(actors.userA.id)

    expect((await remove(actors.userA.client, { vehicleId: vehicle.id })).status).toBe(200)

    expect(await ledgerOf(actors.userA.id)).toEqual(before)
    const { rows } = await db.query(
      `select amount, reason, vehicle_id from public.credit_ledger where reference = $1`,
      [`vehicle:${vehicle.id}`],
    )
    expect(rows).toEqual([{ amount: -1, reason: 'debit', vehicle_id: null }])
    expect(
      await count(
        `select count(*) from public.credit_ledger where user_id = $1 and reason = 'refund'`,
        [actors.userA.id],
      ),
    ).toBe(0)
  })

  test('keeps an original that another vehicle of the user still lists', async () => {
    const first = await seedVehicle(actors.userA, { status: 'failed' })
    const shared = first.originals[0] ?? ''
    const own = `${actors.userA.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`
    await store(RAW, own)
    const second = await seedVehicle(actors.userA, { originals: [shared, own] })

    expect((await remove(actors.userA.client, { vehicleId: second.id })).status).toBe(200)

    expect(await exists(RAW, shared)).toBe(true)
    expect(await exists(RAW, own)).toBe(false)
    expect(await vehicleExists(first.id)).toBe(true)
  })

  test('a second call for a deleted vehicle answers not_found', async () => {
    const vehicle = await seedVehicle(actors.userA)
    expect((await remove(actors.userA.client, { vehicleId: vehicle.id })).status).toBe(200)

    expect(await remove(actors.userA.client, { vehicleId: vehicle.id })).toEqual({
      status: 404,
      body: { error: 'not_found' },
    })
  })
})

describe('refusals', () => {
  test('a processing vehicle answers processing and keeps everything', async () => {
    const vehicle = await seedVehicle(actors.userA, { status: 'processing' })
    const before = await snapshot(actors.userA, vehicle)

    expect(await remove(actors.userA.client, { vehicleId: vehicle.id })).toEqual({
      status: 409,
      body: { error: 'processing' },
    })
    expect(await snapshot(actors.userA, vehicle)).toEqual(before)
    expect(before.files.every(Boolean)).toBe(true)
  })

  test('the vehicle of another garage and an unknown id answer the same not_found', async () => {
    const vehicle = await seedVehicle(actors.userA)
    const before = await snapshot(actors.userA, vehicle)

    const foreign = await remove(actors.userB.client, { vehicleId: vehicle.id })
    const unknown = await remove(actors.userB.client, { vehicleId: crypto.randomUUID() })

    expect(foreign).toEqual({ status: 404, body: { error: 'not_found' } })
    expect(unknown).toEqual(foreign)
    expect(await snapshot(actors.userA, vehicle)).toEqual(before)
    expect(before.files.every(Boolean)).toBe(true)
  })

  test.each([
    ['no vehicleId', {}],
    ['a vehicleId that is not a UUID', { vehicleId: 'not-a-uuid' }],
    ['another field', { vehicleId: crypto.randomUUID(), userId: crypto.randomUUID() }],
  ])('%s answers invalid_request', async (_, body) => {
    expect(await remove(actors.userA.client, body)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    })
  })

  test('a visitor without a session answers unauthorized and deletes nothing', async () => {
    const vehicle = await seedVehicle(actors.userA)

    expect(await remove(actors.anonymous, { vehicleId: vehicle.id })).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    expect(await vehicleExists(vehicle.id)).toBe(true)
  })

  test('a method other than POST answers method_not_allowed', async () => {
    const { apiUrl, publishableKey } = inject('stack')
    const { data } = await actors.userA.client.auth.getSession()
    const response = await fetch(`${apiUrl}/functions/v1/${FUNCTION}`, {
      method: 'GET',
      headers: { apikey: publishableKey, Authorization: `Bearer ${data.session?.access_token}` },
    })

    expect(response.status).toBe(405)
    expect(await response.json()).toEqual({ error: 'method_not_allowed' })
  })
})

describe('the clients', () => {
  test('cannot delete a vehicle, even their own', async () => {
    const vehicle = await seedVehicle(actors.userA)

    for (const client of [actors.userA.client, actors.anonymous]) {
      const { error } = await client.from('vehicles').delete().eq('id', vehicle.id)
      expect(error?.code).toBe('42501')
    }
    expect(await vehicleExists(vehicle.id)).toBe(true)
  })

  test('the guard finds no unsafe object', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})

describe('a failure after some files were removed', () => {
  test('keeps the row, answers unexpected, and a second call completes', async () => {
    const userId = 'owner'
    const vehicleId = crypto.randomUUID()
    const outputs = new Set([`${userId}/${vehicleId}/0.jpg`])
    const originals = new Set([`${userId}/draft/0.jpg`])
    let row = true
    let removals = 0
    const fake: Store = {
      findUser: async (token) => (token === 'token-of-the-test' ? userId : null),
      findVehicle: async (owner, id) =>
        row && owner === userId && id === vehicleId
          ? { status: 'completed', originalPhotos: [...originals], draftId: 'draft' }
          : null,
      sharedPhotos: async () => [],
      listOutputs: async () => [...outputs],
      remove: async (bucket, paths) => {
        removals += 1
        // The second removal of the first call fails: the outputs are gone, not the originals.
        if (removals === 2) throw new Error(`remove failed for ${paths[0] ?? ''}`)
        const names = bucket === OUTPUTS ? outputs : originals
        for (const path of paths) names.delete(path)
      },
      deletePrefill: async () => {},
      deleteVehicle: async () => {
        const deleted = row
        row = false
        return deleted
      },
    }
    const request = () =>
      new Request(`https://functions.example.test/${FUNCTION}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-of-the-test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId }),
      })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const failed = await handleDelete(request(), fake)
      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: 'unexpected' })
      expect(row).toBe(true)
      expect(outputs.size).toBe(0)
      expect(originals.size).toBe(1)
      expect(logged.mock.calls).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
    } finally {
      logged.mockRestore()
    }

    const completed = await handleDelete(request(), fake)
    expect(await completed.json()).toEqual({ deleted: vehicleId })
    expect(originals.size).toBe(0)
    expect(row).toBe(false)
  })
})
