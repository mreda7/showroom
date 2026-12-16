import type { SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const OUTPUTS = 'showroom-outputs'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

let db: Client
let actors: TestActors
let seeded: Record<'completed' | 'processing' | 'failed', { id: string; output: string }>

/** Inserts a vehicle of user A as the owner of the tables, with an output stored for it. */
async function seed(status: 'completed' | 'processing' | 'failed') {
  const userId = actors.userA.id
  const id = crypto.randomUUID()
  const output = `${userId}/${id}/0.jpg`
  // Not inserted as `processing` first: the trigger that dispatches a generation stays out.
  await db.query(
    `insert into public.vehicles
      (id, user_id, idempotency_key, title, specs, original_photos, generated_photos, status)
    values ($1, $2, gen_random_uuid(), 'Peugeot 308', '{}', $3, $4, $5)`,
    [id, userId, [`${userId}/draft/photo`], status === 'completed' ? [output] : [], status],
  )
  const { error } = await actors.admin.storage
    .from(OUTPUTS)
    .upload(output, JPEG, { contentType: 'image/jpeg' })
  if (error) throw error
  return { id, output }
}

/** The rows that a user reads for this id, as the result screen asks for them. */
async function readVehicle(client: SupabaseClient, id: string) {
  const { data, error } = await client
    .from('vehicles')
    .select('id,status,generated_photos')
    .eq('id', id)
  if (error) throw error
  return data
}

/** The ledger of a user and the balance that the user reads. */
async function creditsOf(userId: string) {
  const { rows } = await db.query<{ count: number; sum: number }>(
    `select count(*)::integer as count, coalesce(sum(amount), 0)::integer as sum
    from public.credit_ledger where user_id = $1`,
    [userId],
  )
  const balances = await db.query<{ balance: number }>(
    'select balance from public.credit_balances where user_id = $1',
    [userId],
  )
  return { ledger: rows[0], balance: balances.rows[0]?.balance ?? 0 }
}

/** How Storage refuses to sign an object that does not exist. */
async function missingObjectError() {
  const path = `${actors.userA.id}/${crypto.randomUUID()}/0.jpg`
  const { error } = await actors.userA.client.storage.from(OUTPUTS).createSignedUrl(path, 60)
  return error?.message
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  seeded = {
    completed: await seed('completed'),
    processing: await seed('processing'),
    failed: await seed('failed'),
  }
  await db.query('select public.debit_credit($1, $2, 1)', [actors.userA.id, seeded.completed.id])
})

afterAll(async () => {
  await actors.admin.storage.from(OUTPUTS).remove(Object.values(seeded).map(({ output }) => output))
  await actors.cleanup()
  await db.end()
})

test('reopening a completed vehicle and downloading its photos uses no credit', async () => {
  const { client } = actors.userA
  const before = await creditsOf(actors.userA.id)
  const { id, output } = seeded.completed

  const read = await readVehicle(client, id)
  expect(read).toEqual([{ id, status: 'completed', generated_photos: [output] }])
  const bucket = client.storage.from(OUTPUTS)
  const one = await bucket.createSignedUrl(output, 60, { download: true })
  expect(one.error).toBeNull()
  const response = await fetch(one.data?.signedUrl ?? '')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG)
  const all = await bucket.createSignedUrls([output], 60)
  expect(all.error).toBeNull()
  expect(all.data?.[0]?.signedUrl).toBeTruthy()

  expect(await creditsOf(actors.userA.id)).toEqual(before)
})

test.each(['processing', 'failed'] as const)(
  'the outputs of a %s vehicle cannot be signed, as a missing object',
  async (status) => {
    const { id, output } = seeded[status]
    expect(await readVehicle(actors.userA.client, id)).toEqual([
      { id, status, generated_photos: [] },
    ])

    const { data, error } = await actors.userA.client.storage
      .from(OUTPUTS)
      .createSignedUrl(output, 60)

    expect(data).toBeNull()
    expect(error?.message).toBe(await missingObjectError())
  },
)

test('B cannot read the vehicle of A nor sign its photos, and the balance of A stays', async () => {
  const before = await creditsOf(actors.userA.id)
  const { id, output } = seeded.completed

  expect(await readVehicle(actors.userB.client, id)).toEqual([])
  const { data, error } = await actors.userB.client.storage
    .from(OUTPUTS)
    .createSignedUrl(output, 60)

  expect(data).toBeNull()
  expect(error?.message).toBe(await missingObjectError())
  expect(await creditsOf(actors.userA.id)).toEqual(before)
})
