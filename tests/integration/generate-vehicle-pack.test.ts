import { createClient, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { handleStart, type Store } from '../../supabase/functions/generate-vehicle-pack/start.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { newTestEmail } from './support/sweep'

const RAW = 'raw-uploads'
const FUNCTION = 'generate-vehicle-pack'
const WORKER_SECRETS = ['vehicle_pack_worker_url', 'vehicle_pack_worker_secret'] as const

interface Answer {
  status: number
  body: unknown
}

interface User {
  id: string
  client: SupabaseClient
}

interface VehicleRow {
  id: string
  idempotency_key: string
  title: string | null
  specs: Record<string, unknown>
  showroom_preset: string
  mask_plate: boolean
  original_photos: string[]
  status: string
  created_at: Date
}

const SPECS = {
  year: 2019,
  mileage: 85000,
  fuel_gearbox: 'Diesel, manuelle',
  price: 12900,
  notes: 'Première main',
}

let db: Client
let actors: TestActors
const extraUsers: string[] = []
/** The Vault secrets this file created, removed at the end. */
const createdSecrets: string[] = []

async function newUser({ verified = true } = {}): Promise<User> {
  const { apiUrl, publishableKey } = inject('stack')
  const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
  const created = await actors.admin.auth.admin.createUser({ ...credentials, email_confirm: true })
  if (created.error) throw created.error
  const { id } = created.data.user
  extraUsers.push(id)
  const client = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { error } = await client.auth.signInWithPassword(credentials)
  if (error) throw error
  if (!verified) {
    // The session stays; the token and the metadata still say verified, the account does not.
    await db.query(
      `update auth.users set email_confirmed_at = null,
        raw_user_meta_data = raw_user_meta_data || '{"email_verified": true}'
      where id = $1`,
      [id],
    )
  }
  return { id, client }
}

/** Stores the photos of a draft as the administrator, one after the other. */
async function seedPhotos(userId: string, draftId: string, count: number): Promise<string[]> {
  const paths: string[] = []
  for (let index = 0; index < count; index += 1) {
    const path = `${userId}/${draftId}/${crypto.randomUUID()}`
    const { error } = await actors.admin.storage
      .from(RAW)
      .upload(path, new Uint8Array([0xff, 0xd8, 0xff, index]), { contentType: 'image/jpeg' })
    if (error) throw error
    paths.push(path)
  }
  return paths
}

/** A first generation of a new draft with `count` stored photos. */
async function newDraft(user: User, count = 2) {
  const draftId = crypto.randomUUID()
  const photos = await seedPhotos(user.id, draftId, count)
  return {
    draftId,
    photos,
    body: {
      idempotencyKey: draftId,
      draftId,
      photos,
      specs: SPECS,
      makeModel: 'Peugeot 308',
      decor: 'bright_studio',
      maskPlate: false,
    } as Record<string, unknown>,
  }
}

async function generate(
  client: SupabaseClient,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
    body: body as Record<string, unknown>,
    headers,
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

async function vehiclesOf(userId: string): Promise<VehicleRow[]> {
  const { rows } = await db.query<VehicleRow>(
    'select * from public.vehicles where user_id = $1 order by created_at, id',
    [userId],
  )
  return rows
}

async function debitsOf(userId: string) {
  const { rows } = await db.query<{ vehicle_id: string | null }>(
    `select vehicle_id from public.credit_ledger where user_id = $1 and reason = 'debit'`,
    [userId],
  )
  return rows
}

/** Nothing was created and nothing debited. */
async function expectNothingFor(userId: string) {
  expect(await vehiclesOf(userId)).toEqual([])
  expect(await debitsOf(userId)).toEqual([])
}

/** Inserts a vehicle as the owner of the tables: setup only. */
async function seedVehicle(
  userId: string,
  photos: string[],
  { status = 'failed', age = '1 hour' } = {},
): Promise<VehicleRow> {
  const { rows } = await db.query<VehicleRow>(
    `insert into public.vehicles
      (user_id, idempotency_key, title, specs, showroom_preset, mask_plate, original_photos, status,
        created_at)
    values ($1, gen_random_uuid(), 'Renault Clio', $2, 'clean_outdoor', false, $3, $4,
      now() - $5::interval)
    returning *`,
    [userId, SPECS, photos, status, age],
  )
  const row = rows[0]
  if (!row) throw new Error('the vehicle was not created')
  return row
}

/** Uses the trial credit of the user without a vehicle, directly in the ledger. */
async function spendTrial(userId: string) {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, -1, 'trial', 'debit', 'trial-used:' || gen_random_uuid())`,
    [userId],
  )
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  // Any URL and secret make the worker configured. pg_net refuses a URL without a scheme, and an
  // unreachable host only fails the call, after the commit.
  for (const name of WORKER_SECRETS) {
    const { rows } = await db.query('select 1 from vault.secrets where name = $1', [name])
    if (rows.length > 0) continue
    const value =
      name === 'vehicle_pack_worker_url'
        ? 'https://worker.example.test/run'
        : `test-value-of-${name}`
    await db.query('select vault.create_secret($1, $2)', [value, name])
    createdSecrets.push(name)
  }
})

afterAll(async () => {
  if (createdSecrets.length > 0) {
    await db.query('delete from vault.secrets where name = any($1)', [createdSecrets])
  }
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = any($2)`,
    [RAW, [actors.userA.id, actors.userB.id, ...extraUsers]],
  )
  if (rows.length > 0) await actors.admin.storage.from(RAW).remove(rows.map(({ name }) => name))
  await actors.cleanup()
  await db.end()
})

describe('first generation', () => {
  test('nominal: answers processing at once, with the photos in the order sent, and one debit', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 3)
    const photos = [...draft.photos].reverse()

    const answer = await generate(user.client, { ...draft.body, photos })

    const vehicles = await vehiclesOf(user.id)
    expect(vehicles).toHaveLength(1)
    const [vehicle] = vehicles
    expect(answer).toEqual({ status: 200, body: { vehicleId: vehicle?.id, status: 'processing' } })
    expect(vehicle).toMatchObject({
      idempotency_key: draft.draftId,
      title: 'Peugeot 308',
      specs: SPECS,
      showroom_preset: 'bright_studio',
      mask_plate: false,
      original_photos: photos,
      status: 'processing',
    })
    expect(await debitsOf(user.id)).toEqual([{ vehicle_id: vehicle?.id }])
  })

  test('empty details are kept as null, and an empty make and model gives no title', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 1)

    const answer = await generate(user.client, {
      ...draft.body,
      specs: { year: null, mileage: null, fuel_gearbox: null, price: null, notes: null },
      makeModel: '   ',
    })

    expect(answer.status).toBe(200)
    expect(await vehiclesOf(user.id)).toMatchObject([
      {
        title: null,
        specs: { year: null, mileage: null, fuel_gearbox: null, price: null, notes: null },
      },
    ])
  })

  test('the owner named by the client must be the user of the session', async () => {
    const user = await newUser()
    const draft = await newDraft(user)

    const other = await generate(user.client, draft.body, { 'X-Garage-Owner': actors.userB.id })
    expect(other).toEqual({ status: 409, body: { error: 'wrong_user' } })
    await expectNothingFor(user.id)

    const same = await generate(user.client, draft.body, { 'X-Garage-Owner': user.id })
    expect(same.status).toBe(200)
  })

  test('a visitor without a session', async () => {
    const user = await newUser()
    const draft = await newDraft(user)

    expect(await generate(actors.anonymous, draft.body)).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    await expectNothingFor(user.id)
  })

  test('a method other than POST', async () => {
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

describe('the same key', () => {
  test('twice, even with another body, gives the same vehicle and one debit', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 2)

    const first = await generate(user.client, draft.body)
    const second = await generate(user.client, {
      ...draft.body,
      photos: [draft.photos[0]],
      makeModel: 'Autre',
    })

    expect(first.status).toBe(200)
    expect(second).toEqual(first)
    expect(await vehiclesOf(user.id)).toMatchObject([{ title: 'Peugeot 308' }])
    expect(await debitsOf(user.id)).toHaveLength(1)
  })

  test('in parallel, gives the same vehicle and one debit', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 2)

    const answers = await Promise.all(
      Array.from({ length: 4 }, () => generate(user.client, draft.body)),
    )

    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200])
    expect(new Set(answers.map(({ body }) => JSON.stringify(body))).size).toBe(1)
    expect(await vehiclesOf(user.id)).toHaveLength(1)
    expect(await debitsOf(user.id)).toHaveLength(1)
  })

  test('of another user never returns their vehicle', async () => {
    const a = await newUser()
    const b = await newUser()
    const draftA = await newDraft(a)
    const photosB = await seedPhotos(b.id, draftA.draftId, 2)

    const ofA = await generate(a.client, draftA.body)
    const ofB = await generate(b.client, { ...draftA.body, photos: photosB })

    expect(ofA.status).toBe(200)
    expect(ofB.status).toBe(200)
    expect(ofB.body).not.toEqual(ofA.body)
    expect(await vehiclesOf(b.id)).toMatchObject([{ original_photos: photosB }])
    expect(await debitsOf(b.id)).toHaveLength(1)
  })
})

describe('paths', () => {
  test.each<[string, (user: User, draftId: string, photos: string[]) => string]>([
    ['of another user', (_, draftId) => `${actors.userB.id}/${draftId}/${crypto.randomUUID()}`],
    ['of another draft', (user) => `${user.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`],
    ['going up with ..', (user, draftId) => `${user.id}/${draftId}/..`],
    ['with a name that is not a UUID', (user, draftId) => `${user.id}/${draftId}/photo.jpg`],
    ['with a fourth segment', (_, __, photos) => `${photos[0]}/${crypto.randomUUID()}`],
  ])('a path %s: foreign_path, and nothing is created', async (_, pathOf) => {
    const user = await newUser()
    const draft = await newDraft(user, 2)
    const photos = [draft.photos[0], pathOf(user, draft.draftId, draft.photos)]

    const answer = await generate(user.client, { ...draft.body, photos })

    expect(answer).toEqual({ status: 403, body: { error: 'foreign_path' } })
    await expectNothingFor(user.id)
  })
})

describe('photo set', () => {
  test.each<[string, (draft: { draftId: string; photos: string[] }, userId: string) => string[]]>([
    ['a stored photo missing', ({ photos }) => photos.slice(1)],
    [
      'a photo that is not stored',
      ({ photos, draftId }, userId) => [...photos, `${userId}/${draftId}/${crypto.randomUUID()}`],
    ],
    ['a photo sent twice', ({ photos }) => [...photos, photos[0] ?? '']],
    ['no photo', () => []],
  ])('%s: photos_mismatch, and nothing is created', async (_, photosOf) => {
    const user = await newUser()
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, { ...draft.body, photos: photosOf(draft, user.id) })

    expect(answer).toEqual({ status: 409, body: { error: 'photos_mismatch' } })
    await expectNothingFor(user.id)
  })

  test('7 photos, all stored: photos_mismatch, and nothing is created', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 7)

    const answer = await generate(user.client, draft.body)

    expect(answer).toEqual({ status: 409, body: { error: 'photos_mismatch' } })
    await expectNothingFor(user.id)
  })
})

describe('credits and account', () => {
  test('only a trial credit and 5 photos: photo_limit', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 5)

    const answer = await generate(user.client, draft.body)

    expect(answer).toEqual({ status: 422, body: { error: 'photo_limit' } })
    await expectNothingFor(user.id)
  })

  test('a purchased credit allows 6 photos', async () => {
    const user = await newUser()
    await spendTrial(user.id)
    await db.query(
      `insert into public.credit_ledger (user_id, amount, source, reason, reference)
      values ($1, 1, 'purchase', 'grant', 'purchase:' || gen_random_uuid())`,
      [user.id],
    )
    const draft = await newDraft(user, 6)

    const answer = await generate(user.client, draft.body)

    expect(answer).toMatchObject({ status: 200, body: { status: 'processing' } })
    expect(await vehiclesOf(user.id)).toHaveLength(1)
  })

  test('a subscription credit, granted by a paid invoice, allows 6 photos', async () => {
    const user = await newUser()
    await spendTrial(user.id)
    const { error } = await actors.admin.rpc('grant_invoice', {
      owner: user.id,
      invoice: `in_test_${crypto.randomUUID().replaceAll('-', '')}`,
      credits: 1,
      expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    })
    if (error) throw error
    const draft = await newDraft(user, 6)

    const answer = await generate(user.client, draft.body)

    expect(answer).toMatchObject({ status: 200, body: { status: 'processing' } })
    expect(await vehiclesOf(user.id)).toHaveLength(1)
  })

  test('no credit: no_credit', async () => {
    const user = await newUser()
    await spendTrial(user.id)
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, draft.body)

    expect(answer).toEqual({ status: 402, body: { error: 'no_credit' } })
    expect(await vehiclesOf(user.id)).toEqual([])
  })

  test('an unverified account, whatever its token says and its credits: unverified', async () => {
    const user = await newUser({ verified: false })
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, draft.body)

    expect(answer).toEqual({ status: 403, body: { error: 'unverified' } })
    await expectNothingFor(user.id)
  })
})

describe('invalid input', () => {
  const year = new Date().getFullYear()

  test.each<[string, (body: Record<string, unknown>) => unknown]>([
    ['a body that is not an object', () => 'secret-value'],
    ['an unknown key', (body) => ({ ...body, extra: 'secret-value' })],
    ['an unknown key in specs', (body) => ({ ...body, specs: { ...SPECS, color: 'secret' } })],
    ['a key that is not a UUID', (body) => ({ ...body, idempotencyKey: 'secret-value' })],
    [
      'a first generation whose key is not the draft',
      (body) => ({
        ...body,
        idempotencyKey: crypto.randomUUID(),
      }),
    ],
    ['photos that are not strings', (body) => ({ ...body, photos: [1, 2] })],
    ['a year before 1900', (body) => ({ ...body, specs: { ...SPECS, year: 1899 } })],
    ['a year after next year', (body) => ({ ...body, specs: { ...SPECS, year: year + 2 } })],
    ['a year that is not an integer', (body) => ({ ...body, specs: { ...SPECS, year: 2019.5 } })],
    ['a year as text', (body) => ({ ...body, specs: { ...SPECS, year: '2019' } })],
    ['a negative mileage', (body) => ({ ...body, specs: { ...SPECS, mileage: -1 } })],
    ['a mileage over 999 999', (body) => ({ ...body, specs: { ...SPECS, mileage: 1_000_000 } })],
    ['a price of 0', (body) => ({ ...body, specs: { ...SPECS, price: 0 } })],
    ['a price over 9 999 999', (body) => ({ ...body, specs: { ...SPECS, price: 10_000_000 } })],
    [
      'a fuel and gearbox over 60 characters',
      (body) => ({
        ...body,
        specs: { ...SPECS, fuel_gearbox: 'x'.repeat(61) },
      }),
    ],
    [
      'notes over 500 characters',
      (body) => ({
        ...body,
        specs: { ...SPECS, notes: 'x'.repeat(501) },
      }),
    ],
    [
      'notes with a control character',
      (body) => ({
        ...body,
        specs: { ...SPECS, notes: 'secret\u0007value' },
      }),
    ],
    ['a make and model over 80 characters', (body) => ({ ...body, makeModel: 'x'.repeat(81) })],
    ['an unknown decor', (body) => ({ ...body, decor: 'beach' })],
    ['a mask that is not a boolean', (body) => ({ ...body, maskPlate: 'yes' })],
    ['a retry with photos', (body) => ({ ...body, retryOf: crypto.randomUUID() })],
  ])('%s: invalid_input, without the values', async (_, change) => {
    const user = await newUser()
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, change(draft.body))

    expect(answer).toEqual({ status: 400, body: { error: 'invalid_input' } })
    await expectNothingFor(user.id)
  })

  test('the bounds themselves are accepted', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 1)
    const specs = {
      year: year + 1,
      mileage: 999_999,
      fuel_gearbox: 'x'.repeat(60),
      price: 9_999_999,
      notes: 'x'.repeat(500),
    }

    const answer = await generate(user.client, {
      ...draft.body,
      specs,
      makeModel: ` ${'x'.repeat(80)} `,
    })

    expect(answer.status).toBe(200)
    expect(await vehiclesOf(user.id)).toMatchObject([{ specs, title: 'x'.repeat(80) }])
  })
})

describe('retry of a failed pack', () => {
  async function failedPack(user: User, options: { status?: string; age?: string } = {}) {
    const draftId = crypto.randomUUID()
    const photos = await seedPhotos(user.id, draftId, 2)
    return seedVehicle(user.id, photos, options)
  }

  test('creates and debits a new vehicle with the details and photos of the failed one', async () => {
    const user = await newUser()
    const failed = await failedPack(user)
    const key = crypto.randomUUID()

    const answer = await generate(user.client, { idempotencyKey: key, retryOf: failed.id })

    const vehicles = await vehiclesOf(user.id)
    const created = vehicles.find(({ id }) => id !== failed.id)
    expect(answer).toEqual({ status: 200, body: { vehicleId: created?.id, status: 'processing' } })
    expect(created).toMatchObject({
      idempotency_key: key,
      title: failed.title,
      specs: failed.specs,
      showroom_preset: failed.showroom_preset,
      mask_plate: failed.mask_plate,
      original_photos: failed.original_photos,
      status: 'processing',
    })
    expect(await debitsOf(user.id)).toEqual([{ vehicle_id: created?.id }])
  })

  test('a vehicle of another user: not_found', async () => {
    const owner = await newUser()
    const failed = await failedPack(owner)
    const user = await newUser()

    const answer = await generate(user.client, {
      idempotencyKey: crypto.randomUUID(),
      retryOf: failed.id,
    })

    expect(answer).toEqual({ status: 404, body: { error: 'not_found' } })
    await expectNothingFor(user.id)
    expect(await vehiclesOf(owner.id)).toHaveLength(1)
  })

  test('a vehicle that does not exist: not_found', async () => {
    const user = await newUser()

    const answer = await generate(user.client, {
      idempotencyKey: crypto.randomUUID(),
      retryOf: crypto.randomUUID(),
    })

    expect(answer).toEqual({ status: 404, body: { error: 'not_found' } })
    await expectNothingFor(user.id)
  })

  test.each(['processing', 'completed'])('a %s vehicle: not_failed', async (status) => {
    const user = await newUser()
    const vehicle = await failedPack(user, { status })

    const answer = await generate(user.client, {
      idempotencyKey: crypto.randomUUID(),
      retryOf: vehicle.id,
    })

    expect(answer).toEqual({ status: 409, body: { error: 'not_failed' } })
    expect(await vehiclesOf(user.id)).toHaveLength(1)
    expect(await debitsOf(user.id)).toEqual([])
  })

  test('a failure older than 24 hours: photos_gone', async () => {
    const user = await newUser()
    const failed = await failedPack(user, { age: '25 hours' })

    const answer = await generate(user.client, {
      idempotencyKey: crypto.randomUUID(),
      retryOf: failed.id,
    })

    expect(answer).toEqual({ status: 410, body: { error: 'photos_gone' } })
    expect(await vehiclesOf(user.id)).toHaveLength(1)
    expect(await debitsOf(user.id)).toEqual([])
  })

  test('an upload missing: photos_gone', async () => {
    const user = await newUser()
    const failed = await failedPack(user)
    await actors.admin.storage.from(RAW).remove([failed.original_photos[0] ?? ''])

    const answer = await generate(user.client, {
      idempotencyKey: crypto.randomUUID(),
      retryOf: failed.id,
    })

    expect(answer).toEqual({ status: 410, body: { error: 'photos_gone' } })
    expect(await vehiclesOf(user.id)).toHaveLength(1)
    expect(await debitsOf(user.id)).toEqual([])
  })
})

describe('abuse limit', () => {
  test('3 failed packs in the last 24 hours: rate_limited, without debit', async () => {
    const user = await newUser()
    for (let index = 0; index < 3; index += 1) {
      await seedVehicle(user.id, [`${user.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`])
    }
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, draft.body)

    expect(answer).toEqual({ status: 429, body: { error: 'rate_limited' } })
    expect(await vehiclesOf(user.id)).toHaveLength(3)
    expect(await debitsOf(user.id)).toEqual([])
  })

  test('2 recent failures, or older ones, do not count', async () => {
    const user = await newUser()
    for (const age of ['1 hour', '2 hours', '25 hours', '30 hours']) {
      await seedVehicle(user.id, [`${user.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`], {
        age,
      })
    }
    const draft = await newDraft(user, 2)

    const answer = await generate(user.client, draft.body)

    expect(answer.status).toBe(200)
  })
})

describe('not configured', () => {
  test('without the worker URL in Vault: generation_unavailable, without debit', async () => {
    const user = await newUser()
    const draft = await newDraft(user, 2)
    const { rows } = await db.query<{ secret: string }>(
      'select decrypted_secret as secret from vault.decrypted_secrets where name = $1',
      [WORKER_SECRETS[0]],
    )
    const saved = rows[0]?.secret
    if (saved === undefined) throw new Error('the worker URL is not in Vault')

    await db.query('delete from vault.secrets where name = $1', [WORKER_SECRETS[0]])
    let answer: Answer
    try {
      answer = await generate(user.client, draft.body)
    } finally {
      await db.query('select vault.create_secret($1, $2)', [saved, WORKER_SECRETS[0]])
    }

    expect(answer).toEqual({ status: 503, body: { error: 'generation_unavailable' } })
    await expectNothingFor(user.id)
  })

  describe('the handler, with Supabase replaced', () => {
    const userId = crypto.randomUUID()
    const draftId = crypto.randomUUID()
    const photo = `${userId}/${draftId}/${crypto.randomUUID()}`

    function fakeStore(): Store {
      return {
        findUser: async () => userId,
        isVerified: async () => true,
        findByKey: async () => null,
        findVehicle: async () => null,
        workerConfigured: async () => true,
        recentFailures: async () => 0,
        listDraft: async () => [photo],
        credits: async () => ({ balance: 1, paid: false }),
        start: vi.fn(async () => ({ id: crypto.randomUUID(), status: 'processing' as const })),
      }
    }

    const request = () =>
      new Request('https://functions.example.test/generate-vehicle-pack', {
        method: 'POST',
        headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: draftId,
          draftId,
          photos: [photo],
          specs: SPECS,
          makeModel: null,
          decor: 'modern_showroom',
          maskPlate: true,
        }),
      })

    test.each<[string, Record<string, string>]>([
      ['Photoroom without its key', { VISION_PROVIDER: 'simulated' }],
      ['OpenAI without its key', { IMAGE_PROVIDER: 'simulated' }],
      ['no provider key at all', {}],
    ])('%s: generation_unavailable, and start is never called', async (_, env) => {
      const store = fakeStore()
      vi.spyOn(console, 'error').mockImplementation(() => {})

      const response = await handleStart(request(), store, (name) => env[name])

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'generation_unavailable' })
      expect(store.start).not.toHaveBeenCalled()
    })

    test('with both keys, or both simulated, the pack starts', async () => {
      for (const env of [
        { PHOTOROOM_API_KEY: 'key', OPENAI_API_KEY: 'key' },
        { IMAGE_PROVIDER: 'simulated', VISION_PROVIDER: 'simulated' },
      ] as Record<string, string>[]) {
        const store = fakeStore()

        const response = await handleStart(request(), store, (name) => env[name])

        expect(response.status).toBe(200)
        expect(store.start).toHaveBeenCalledOnce()
      }
    })
  })
})
