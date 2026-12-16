import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { newTestEmail } from './support/sweep'

const OUTPUTS = 'showroom-outputs'
const SPECS = { year: 2019, mileage: 85000, fuel_gearbox: 'Diesel', price: 12900, notes: null }

interface VehicleRow {
  id: string
  user_id: string
  idempotency_key: string
  title: string | null
  specs: Record<string, unknown>
  showroom_preset: string
  mask_plate: boolean
  original_photos: string[]
  generated_photos: string[]
  ad_copy: unknown
  status: string
  photos_expire_at: Date | null
  created_at: Date
}

let db: Client
let actors: TestActors
const extraUsers: string[] = []

/** A new verified user with the trial credit, signed in. */
async function newUser(): Promise<{ id: string; client: SupabaseClient }> {
  const { apiUrl, publishableKey } = inject('stack')
  const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
  const created = await actors.admin.auth.admin.createUser({ ...credentials, email_confirm: true })
  if (created.error) throw created.error
  extraUsers.push(created.data.user.id)
  const client = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { error } = await client.auth.signInWithPassword(credentials)
  if (error) throw error
  return { id: created.data.user.id, client }
}

/** Uses the trial credit of the user without a vehicle, directly in the ledger. */
async function spendTrial(userId: string) {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, -1, 'trial', 'debit', 'debit:' || gen_random_uuid())`,
    [userId],
  )
}

const photosOf = (userId: string, count: number, draftId = crypto.randomUUID()) =>
  Array.from({ length: count }, () => `${userId}/${draftId}/${crypto.randomUUID()}`)

/** Inserts a vehicle as the owner of the tables: setup only. */
async function seedVehicle(
  userId: string,
  { status = 'processing', age = '0 hours', photos = photosOf(userId, 2) } = {},
): Promise<VehicleRow> {
  const { rows } = await db.query<VehicleRow>(
    `insert into public.vehicles
      (user_id, idempotency_key, title, specs, original_photos, status, created_at)
    values ($1, gen_random_uuid(), 'Peugeot 308', $2, $3, $4, now() - $5::interval)
    returning *`,
    [userId, SPECS, photos, status, age],
  )
  const row = rows[0]
  if (!row) throw new Error('the vehicle was not created')
  return row
}

async function vehicleById(id: string): Promise<VehicleRow | undefined> {
  const { rows } = await db.query<VehicleRow>('select * from public.vehicles where id = $1', [id])
  return rows[0]
}

async function vehiclesOf(userId: string): Promise<VehicleRow[]> {
  const { rows } = await db.query<VehicleRow>(
    'select * from public.vehicles where user_id = $1 order by created_at, id',
    [userId],
  )
  return rows
}

async function debitsOf(userId: string) {
  const { rows } = await db.query<{ vehicle_id: string | null; reference: string }>(
    `select vehicle_id, reference from public.credit_ledger
    where user_id = $1 and reason = 'debit' and vehicle_id is not null order by created_at`,
    [userId],
  )
  return rows
}

/** Calls start_vehicle_pack as the function does, with the service role. */
async function start(
  ownerId: string,
  { key = crypto.randomUUID(), photos = photosOf(ownerId, 2) } = {},
) {
  return actors.admin
    .rpc('start_vehicle_pack', {
      owner_id: ownerId,
      key,
      title: 'Peugeot 308',
      specs: SPECS,
      preset: 'bright_studio',
      mask: false,
      photos,
    })
    .single<VehicleRow>()
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = any($2)`,
    [OUTPUTS, [actors.userA.id, actors.userB.id]],
  )
  if (rows.length > 0) await actors.admin.storage.from(OUTPUTS).remove(rows.map(({ name }) => name))
  await actors.cleanup()
  await db.end()
})

describe('the table', () => {
  test('defaults: processing, mask on, the modern showroom, no output yet', async () => {
    const user = await newUser()
    const { rows } = await db.query<VehicleRow>(
      `insert into public.vehicles (user_id, idempotency_key, specs, original_photos)
      values ($1, gen_random_uuid(), '{}', $2) returning *`,
      [user.id, photosOf(user.id, 1)],
    )

    expect(rows[0]).toMatchObject({
      status: 'processing',
      mask_plate: true,
      showroom_preset: 'modern_showroom',
      generated_photos: [],
      ad_copy: null,
      photos_expire_at: null,
      title: null,
    })
  })

  test.each([
    ['an unknown key in specs', `'{"color": "gris"}'`, 'array[$2]'],
    ['no photo', `'{}'`, 'array_remove(array[$2], $2)'],
    ['7 photos', `'{}'`, 'array[$2, $2, $2, $2, $2, $2, $2]'],
  ])('refuses %s', async (_, specs, photos) => {
    const user = await newUser()

    await expect(
      db.query(
        `insert into public.vehicles (user_id, idempotency_key, specs, original_photos)
        values ($1, gen_random_uuid(), ${specs}, ${photos})`,
        [user.id, photosOf(user.id, 1)[0]],
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })

  test('refuses an unknown status or decor, and a title over 80 characters', async () => {
    const user = await newUser()
    const insert = (column: string, value: string) =>
      db.query(
        `insert into public.vehicles (user_id, idempotency_key, specs, original_photos, ${column})
        values ($1, gen_random_uuid(), '{}', $2, $3)`,
        [user.id, photosOf(user.id, 1), value],
      )

    await expect(insert('status', 'pending')).rejects.toMatchObject({ code: '23514' })
    await expect(insert('showroom_preset', 'beach')).rejects.toMatchObject({ code: '23514' })
    await expect(insert('title', 'x'.repeat(81))).rejects.toMatchObject({ code: '23514' })
  })

  test('one key per user: the same key is refused for the same user, accepted for another', async () => {
    const key = crypto.randomUUID()
    const insert = (userId: string) =>
      db.query(
        `insert into public.vehicles (user_id, idempotency_key, specs, original_photos)
        values ($1, $2, '{}', $3)`,
        [userId, key, photosOf(userId, 1)],
      )

    await insert(actors.userA.id)
    await expect(insert(actors.userA.id)).rejects.toMatchObject({ code: '23505' })
    await expect(insert(actors.userB.id)).resolves.toBeDefined()
  })
})

describe('access of the clients', () => {
  let ofA: VehicleRow
  let ofB: VehicleRow

  beforeAll(async () => {
    ofA = await seedVehicle(actors.userA.id)
    ofB = await seedVehicle(actors.userB.id)
  })

  test('each user reads only their own vehicles', async () => {
    const readA = await actors.userA.client.from('vehicles').select('id, user_id')
    const readB = await actors.userB.client.from('vehicles').select('id, user_id')

    expect(readA.error).toBeNull()
    expect(readB.error).toBeNull()
    expect(readA.data?.map(({ id }) => id)).toContain(ofA.id)
    expect(readB.data?.map(({ id }) => id)).toContain(ofB.id)
    expect(readA.data?.every(({ user_id }) => user_id === actors.userA.id)).toBe(true)
    expect(readB.data?.every(({ user_id }) => user_id === actors.userB.id)).toBe(true)
  })

  test('the visitor is denied', async () => {
    const { error } = await actors.anonymous.from('vehicles').select()

    expect(error?.code).toBe('42501')
  })

  test('A cannot change, delete or create a vehicle, not even their own', async () => {
    const client = actors.userA.client

    await client
      .from('vehicles')
      .update({ status: 'completed', generated_photos: ['x'], ad_copy: { title: 'x' } })
      .eq('id', ofA.id)
    await client.from('vehicles').update({ status: 'completed' }).eq('id', ofB.id)
    await client.from('vehicles').delete().eq('id', ofA.id)
    await client.from('vehicles').delete().eq('id', ofB.id)
    const forged = crypto.randomUUID()
    await client.from('vehicles').insert({
      id: forged,
      user_id: actors.userA.id,
      idempotency_key: crypto.randomUUID(),
      specs: {},
      original_photos: photosOf(actors.userA.id, 1),
    })

    expect(await vehicleById(ofA.id)).toEqual(ofA)
    expect(await vehicleById(ofB.id)).toEqual(ofB)
    expect(await vehicleById(forged)).toBeUndefined()
  })
})

describe('start_vehicle_pack', () => {
  test('creates the vehicle in processing and debits 1 credit for it', async () => {
    const user = await newUser()
    const photos = photosOf(user.id, 3)

    const { data, error } = await start(user.id, { photos })

    expect(error).toBeNull()
    expect(data).toMatchObject({
      user_id: user.id,
      status: 'processing',
      title: 'Peugeot 308',
      specs: SPECS,
      showroom_preset: 'bright_studio',
      mask_plate: false,
      original_photos: photos,
    })
    expect(await debitsOf(user.id)).toEqual([
      { vehicle_id: data?.id, reference: `debit:${data?.id}` },
    ])
  })

  test('the same key returns the same vehicle, without a second debit, also in parallel', async () => {
    const user = await newUser()
    const key = crypto.randomUUID()

    const answers = await Promise.all([start(user.id, { key }), start(user.id, { key })])
    const again = await start(user.id, { key, photos: photosOf(user.id, 1) })

    const ids = [...answers, again].map(({ data }) => data?.id)
    expect(ids[0]).toBeDefined()
    expect(new Set(ids).size).toBe(1)
    expect(await vehiclesOf(user.id)).toHaveLength(1)
    expect(await debitsOf(user.id)).toHaveLength(1)
  })

  test('the key of another user never returns their vehicle', async () => {
    const a = await newUser()
    const b = await newUser()
    const key = crypto.randomUUID()

    const ofA = await start(a.id, { key })
    const ofB = await start(b.id, { key })

    expect(ofB.data?.id).toBeDefined()
    expect(ofB.data?.id).not.toBe(ofA.data?.id)
    expect(ofB.data?.user_id).toBe(b.id)
    expect(await debitsOf(b.id)).toHaveLength(1)
  })

  test('without credit, the debit raises and no vehicle exists', async () => {
    const user = await newUser()
    await spendTrial(user.id)

    const { error } = await start(user.id)

    expect(error?.message).toBe('no_credit')
    expect(await vehiclesOf(user.id)).toEqual([])
  })

  test('with only a trial credit, 5 photos raise photo_limit and no vehicle exists', async () => {
    const user = await newUser()

    const { error } = await start(user.id, { photos: photosOf(user.id, 5) })

    expect(error?.message).toBe('photo_limit')
    expect(await vehiclesOf(user.id)).toEqual([])
    expect(await debitsOf(user.id)).toEqual([])
  })

  test('only the service role executes it', async () => {
    const { rows } = await db.query<Record<string, boolean>>(
      `select
      has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
      has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
      has_function_privilege('service_role', $1::regprocedure, 'execute') as service_role`,
      ['public.start_vehicle_pack(uuid, uuid, text, jsonb, text, boolean, text[])'],
    )
    expect(rows).toEqual([{ anon: false, authenticated: false, service_role: true }])

    const user = await newUser()
    const { error } = await user.client.rpc('start_vehicle_pack', {
      owner_id: user.id,
      key: crypto.randomUUID(),
      title: null,
      specs: {},
      preset: 'modern_showroom',
      mask: true,
      photos: photosOf(user.id, 1),
    })
    expect(error).not.toBeNull()
    expect(await vehiclesOf(user.id)).toEqual([])
  })
})

test('deleting a vehicle keeps its ledger entries, with vehicle_id null', async () => {
  const user = await newUser()
  const { data } = await start(user.id)
  if (!data) throw new Error('the vehicle was not created')

  await db.query('delete from public.vehicles where id = $1', [data.id])

  const { rows } = await db.query(
    `select reference, vehicle_id from public.credit_ledger where user_id = $1 and reason = 'debit'`,
    [user.id],
  )
  expect(rows).toEqual([{ reference: `debit:${data.id}`, vehicle_id: null }])
})

test('a ledger entry cannot name a vehicle that does not exist', async () => {
  const user = await newUser()

  const vehicleId = crypto.randomUUID()

  await expect(
    db.query(
      `insert into public.credit_ledger (user_id, amount, source, reason, reference, vehicle_id)
      values ($1, -1, 'trial', 'debit', $2, $3)`,
      [user.id, `debit:${vehicleId}`, vehicleId],
    ),
  ).rejects.toMatchObject({ code: '23503' })
})

describe('raw_upload_paths_in_use', () => {
  test('lists the photos of processing, completed and recent failed vehicles only', async () => {
    const user = await newUser()
    const processing = await seedVehicle(user.id, { status: 'processing' })
    const completed = await seedVehicle(user.id, { status: 'completed', age: '30 hours' })
    const recentFailure = await seedVehicle(user.id, { status: 'failed', age: '23 hours' })
    const oldFailure = await seedVehicle(user.id, { status: 'failed', age: '25 hours' })

    const { rows } = await db.query<{ path: string }>(
      'select path from public.raw_upload_paths_in_use() as in_use (path)',
    )
    const paths = rows.map(({ path }) => path)

    for (const vehicle of [processing, completed, recentFailure]) {
      for (const path of vehicle.original_photos) expect(paths).toContain(path)
    }
    for (const path of oldFailure.original_photos) expect(paths).not.toContain(path)
  })
})

describe('the bucket showroom-outputs', () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  const outputOf = (vehicle: VehicleRow) => `${vehicle.user_id}/${vehicle.id}/1.jpg`

  async function seedOutput(vehicle: VehicleRow) {
    const { error } = await actors.admin.storage
      .from(OUTPUTS)
      .upload(outputOf(vehicle), JPEG, { contentType: 'image/jpeg', upsert: true })
    if (error) throw error
    return outputOf(vehicle)
  }

  async function objectsOf(userId: string) {
    const { rows } = await db.query<{ name: string }>(
      `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = $2
      order by name`,
      [OUTPUTS, userId],
    )
    return rows.map(({ name }) => name)
  }

  test('is private, and accepts only JPEG up to 10 MB', async () => {
    const { rows } = await db.query('select * from storage.buckets where id = $1', [OUTPUTS])

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      public: false,
      file_size_limit: String(10 * 1024 * 1024),
      allowed_mime_types: ['image/jpeg'],
    })
  })

  test('A signs the photos of their completed vehicle, and the URL gives the bytes', async () => {
    const vehicle = await seedVehicle(actors.userA.id, { status: 'completed' })
    const path = await seedOutput(vehicle)

    const { data, error } = await actors.userA.client.storage
      .from(OUTPUTS)
      .createSignedUrl(path, 60)

    expect(error).toBeNull()
    const response = await fetch(data?.signedUrl ?? '')
    expect(response.ok).toBe(true)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG)
  })

  test.each(['processing', 'failed'])(
    'A cannot read the photos of their %s vehicle',
    async (status) => {
      const vehicle = await seedVehicle(actors.userA.id, { status })
      const path = await seedOutput(vehicle)
      const bucket = actors.userA.client.storage.from(OUTPUTS)

      expect((await bucket.createSignedUrl(path, 60)).data).toBeNull()
      expect((await bucket.download(path)).data).toBeNull()
    },
  )

  test('A cannot read the photos of a completed vehicle of B', async () => {
    const vehicle = await seedVehicle(actors.userB.id, { status: 'completed' })
    const path = await seedOutput(vehicle)
    const bucket = actors.userA.client.storage.from(OUTPUTS)

    expect((await bucket.createSignedUrl(path, 60)).data).toBeNull()
    expect((await bucket.download(path)).data).toBeNull()
    const listed = await bucket.list(`${actors.userB.id}/${vehicle.id}`)
    expect(listed.data ?? []).toEqual([])
  })

  test('A cannot write, even in the folder of their completed vehicle', async () => {
    const vehicle = await seedVehicle(actors.userA.id, { status: 'completed' })
    const existing = await seedOutput(vehicle)
    const before = await objectsOf(actors.userA.id)
    const bucket = actors.userA.client.storage.from(OUTPUTS)

    const added = await bucket.upload(`${actors.userA.id}/${vehicle.id}/2.jpg`, JPEG, {
      contentType: 'image/jpeg',
    })
    const replaced = await bucket.upload(existing, new Uint8Array([0xff, 0xd8, 0xff, 9]), {
      contentType: 'image/jpeg',
      upsert: true,
    })
    await bucket.remove([existing])

    expect(added.error).not.toBeNull()
    expect(replaced.error).not.toBeNull()
    expect(await objectsOf(actors.userA.id)).toEqual(before)
    const kept = await actors.admin.storage.from(OUTPUTS).download(existing)
    expect(new Uint8Array((await kept.data?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(JPEG)
  })
})
