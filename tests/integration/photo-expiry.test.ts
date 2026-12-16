import type { SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { handleCleanup, type Store } from '../../supabase/functions/raw-uploads-cleanup/cleanup.ts'
import { createTestActors, type TestActors, type TestUser } from './support/actors'
import { runCleanup, withSecret } from './support/cleanup'
import { openDatabase } from './support/database'

const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

type Status = 'processing' | 'completed' | 'failed'

interface Seeded {
  id: string
  originals: string[]
  outputs: string[]
}

interface SeedOptions {
  status?: Status
  /** SQL of `photos_expire_at`, relative to `now()`. */
  expireAt?: string
  /** Names of raw-uploads already stored, shared with another vehicle. */
  originals?: string[]
  /** Store outputs even when the vehicle lists none, as a runner that stopped midway. */
  outputs?: number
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
 * A vehicle of `user`, inserted as the owner of the tables with its files stored. Completed and
 * 60 days old unless told otherwise.
 */
async function seedVehicle(user: TestUser, options: SeedOptions = {}): Promise<Seeded> {
  const { status = 'completed', expireAt = `now() - interval '1 minute'`, outputs = 2 } = options
  const id = crypto.randomUUID()
  const originals = options.originals ?? [
    `${user.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`,
    `${user.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`,
  ]
  const outputPaths = Array.from({ length: outputs }, (_, index) => `${user.id}/${id}/${index}.jpg`)
  if (!options.originals) for (const path of originals) await store(RAW, path)
  for (const path of outputPaths) await store(OUTPUTS, path)
  await db.query(
    `insert into public.vehicles
      (id, user_id, idempotency_key, title, specs, original_photos, generated_photos, ad_copy,
        status, photos_expire_at)
    values ($1, $2, gen_random_uuid(), 'Peugeot 308', '{"year": 2019}', $3, $4,
      '{"title": "Peugeot 308", "hook": "Sobre.", "bullets": [], "call_to_action": "Appelez."}',
      $5, ${status === 'completed' ? expireAt : 'null'})`,
    [id, user.id, originals, status === 'completed' ? outputPaths : [], status],
  )
  return { id, originals, outputs: outputPaths }
}

/** A file stored in a folder of no vehicle. */
async function seedOrphan(user: TestUser): Promise<string> {
  const path = `${user.id}/${crypto.randomUUID()}/0.jpg`
  await store(OUTPUTS, path)
  return path
}

async function exists(bucket: string, path: string): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from storage.objects where bucket_id = $1 and name = $2',
    [bucket, path],
  )
  return rows.length === 1
}

async function readRow(id: string) {
  const { rows } = await db.query(
    `select title, specs, ad_copy, status, photos_expire_at, original_photos, generated_photos
    from public.vehicles where id = $1`,
    [id],
  )
  return rows[0] as unknown
}

async function canSign(client: SupabaseClient, bucket: string, path: string): Promise<boolean> {
  const { data } = await client.storage.from(bucket).createSignedUrl(path, 60)
  return Boolean(data?.signedUrl)
}

/** Every file of the test users, in both buckets. */
async function clear() {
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
  await db.query('delete from public.vehicles where user_id = any($1)', [
    [actors.userA.id, actors.userB.id],
  ])
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await clear()
  await actors.cleanup()
  await db.end()
})

describe('the expiry of the photos', () => {
  beforeEach(async () => {
    await clear()
    // Files that earlier tests left on the local stack would change the count.
    expect((await runCleanup(withSecret())).status).toBe(200)
  })

  test('on day 59, the photos stay and their owner still signs them', async () => {
    const vehicle = await seedVehicle(actors.userA, { expireAt: `now() + interval '1 day'` })

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 0 } })

    for (const path of vehicle.originals) {
      expect(await exists(RAW, path)).toBe(true)
      expect(await canSign(actors.userA.client, RAW, path)).toBe(true)
    }
    for (const path of vehicle.outputs) {
      expect(await exists(OUTPUTS, path)).toBe(true)
      expect(await canSign(actors.userA.client, OUTPUTS, path)).toBe(true)
    }
  })

  test('on day 60, the originals and outputs are deleted, the row is unchanged', async () => {
    const vehicle = await seedVehicle(actors.userA)
    const before = await readRow(vehicle.id)

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 4 } })

    for (const path of vehicle.originals) expect(await exists(RAW, path)).toBe(false)
    for (const path of vehicle.outputs) expect(await exists(OUTPUTS, path)).toBe(false)
    expect(await readRow(vehicle.id)).toEqual(before)
  })

  test('a second run deletes nothing more', async () => {
    await seedVehicle(actors.userA)

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 4 } })
    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 0 } })
  })

  test('an original that a vehicle not expired still lists is kept', async () => {
    const expired = await seedVehicle(actors.userA)
    // A retry reuses the paths of the vehicle that failed.
    const retry = await seedVehicle(actors.userA, {
      originals: expired.originals,
      expireAt: `now() + interval '30 days'`,
    })

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 2 } })

    for (const path of expired.originals) {
      expect(await exists(RAW, path)).toBe(true)
      expect(await canSign(actors.userA.client, RAW, path)).toBe(true)
    }
    for (const path of expired.outputs) expect(await exists(OUTPUTS, path)).toBe(false)
    for (const path of retry.outputs) expect(await exists(OUTPUTS, path)).toBe(true)
  })

  test('the outputs of failed vehicles and of no vehicle go, those of a processing one stay', async () => {
    const failed = await seedVehicle(actors.userA, { status: 'failed', outputs: 1 })
    const processing = await seedVehicle(actors.userA, { status: 'processing', outputs: 1 })
    const orphan = await seedOrphan(actors.userA)

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 2 } })

    for (const path of failed.outputs) expect(await exists(OUTPUTS, path)).toBe(false)
    expect(await exists(OUTPUTS, orphan)).toBe(false)
    for (const path of processing.outputs) expect(await exists(OUTPUTS, path)).toBe(true)
    // Uploaded just now: a failed vehicle keeps its originals 24 hours, for a retry.
    for (const path of [...failed.originals, ...processing.originals]) {
      expect(await exists(RAW, path)).toBe(true)
    }
  })

  test('the expired files of A go, the files of B stay', async () => {
    const ofA = await seedVehicle(actors.userA)
    const ofB = await seedVehicle(actors.userB, { expireAt: `now() + interval '1 day'` })

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 4 } })

    for (const path of ofA.originals) expect(await exists(RAW, path)).toBe(false)
    for (const path of ofA.outputs) expect(await exists(OUTPUTS, path)).toBe(false)
    for (const path of ofB.originals) expect(await exists(RAW, path)).toBe(true)
    for (const path of ofB.outputs) expect(await exists(OUTPUTS, path)).toBe(true)
  })
})

describe('the read at expiry, before the job runs', () => {
  beforeEach(async () => {
    await clear()
  })

  test('Storage refuses to sign the outputs and originals of an expired vehicle', async () => {
    const vehicle = await seedVehicle(actors.userA)
    const bucket = actors.userA.client.storage

    for (const path of vehicle.outputs) {
      expect(await canSign(actors.userA.client, OUTPUTS, path)).toBe(false)
      expect((await bucket.from(OUTPUTS).download(path)).data).toBeNull()
    }
    for (const path of vehicle.originals) {
      expect(await canSign(actors.userA.client, RAW, path)).toBe(false)
      expect((await bucket.from(RAW).download(path)).data).toBeNull()
    }
  })

  test('the owner signs them until the exact expiry', async () => {
    const vehicle = await seedVehicle(actors.userA, { expireAt: `now() + interval '1 minute'` })

    for (const path of vehicle.outputs) {
      expect(await canSign(actors.userA.client, OUTPUTS, path)).toBe(true)
    }
    for (const path of vehicle.originals) {
      expect(await canSign(actors.userA.client, RAW, path)).toBe(true)
    }
  })

  test('a draft photo of no vehicle stays readable by its owner', async () => {
    const path = `${actors.userA.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`
    await store(RAW, path)

    expect(await canSign(actors.userA.client, RAW, path)).toBe(true)
  })
})

describe('the database function', () => {
  test('only the service role executes public.showroom_outputs_to_delete()', async () => {
    const { rows } = await db.query<Record<string, boolean>>(
      `select
      has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
      has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
      has_function_privilege('service_role', $1::regprocedure, 'execute') as service_role`,
      ['public.showroom_outputs_to_delete()'],
    )
    expect(rows).toEqual([{ anon: false, authenticated: false, service_role: true }])
  })
})

describe('a failure during a batch, then the next run', () => {
  /** A bucket in memory whose `failAt`-th removal (from 1) throws once. */
  function memoryBucket(count: number, prefix: string, failAt?: number) {
    const names = new Set(Array.from({ length: count }, (_, index) => `${prefix}/${index}.jpg`))
    let removals = 0
    const bucket: Store = {
      listExpired: async () => [...names],
      remove: async (paths) => {
        removals += 1
        if (removals === failAt) throw new Error(`remove failed for ${paths[0] ?? ''}`)
        for (const path of paths) names.delete(path)
        return paths.length
      },
    }
    return { bucket, names }
  }

  const request = () =>
    new Request('https://functions.example.test/raw-uploads-cleanup', {
      method: 'POST',
      headers: { 'X-Cleanup-Secret': 'secret-of-the-test' },
    })

  test('answers unexpected, and the next run deletes what remains, then nothing', async () => {
    const raw = memoryBucket(150, 'owner/draft')
    const outputs = memoryBucket(150, 'owner/vehicle', 2)
    const run = () => handleCleanup(request(), [raw.bucket, outputs.bucket], 'secret-of-the-test')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const failed = await run()
      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: 'unexpected' })
      expect(raw.names.size).toBe(0)
      expect(outputs.names.size).toBe(50)
      expect(logged.mock.calls).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
    } finally {
      logged.mockRestore()
    }

    const resumed = await run()
    expect(await resumed.json()).toEqual({ deleted: 50 })
    expect(outputs.names.size).toBe(0)

    const empty = await run()
    expect(await empty.json()).toEqual({ deleted: 0 })
  })
})
