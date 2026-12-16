import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import {
  handleTask,
  ProviderError,
  runTask,
  type Deps,
  type Outcome,
  type Result,
  type Task,
} from '../../supabase/functions/vehicle-pack-task/runner.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'

const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const WORKER = 'vehicle-pack-task'
const VAULT = ['vehicle_pack_worker_url', 'vehicle_pack_worker_secret'] as const
/** The worker as the database container reaches it, through the API gateway of the local stack. */
const LOCAL_WORKER_URL = `http://api.supabase.internal:8000/functions/v1/${WORKER}`
/** A pack with simulated providers takes well under this. */
const PACK_TIMEOUT_MS = 40_000

const SPECS = { year: 2019, mileage: 85000, fuel_gearbox: 'Diesel, manuelle', price: 12900 }

interface TaskRow {
  id: string
  kind: 'photo' | 'listing'
  position: number | null
  source_path: string | null
  status: string
  attempts: number
  output_path: string | null
}

interface VehicleRow {
  id: string
  status: string
  generated_photos: string[]
  ad_copy: Record<string, unknown> | null
  photos_expire_at: Date | null
}

let db: Client
let actors: TestActors
/** The Vault secrets of the worker found before the run, restored at the end. */
let savedVault: { name: string; secret: string }[] = []

/** The local-only secret of `supabase/config.jsonc`. */
function readLocalSecret(): string {
  const path = fileURLToPath(new URL('../../supabase/config.jsonc', import.meta.url))
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { edge_runtime?: { secrets?: Record<string, string> } }
  }
  const secret = config?.edge_runtime?.secrets?.VEHICLE_PACK_TASK_SECRET
  if (!secret) throw new Error('supabase/config.jsonc has no local VEHICLE_PACK_TASK_SECRET')
  return secret
}

async function setVault(on: Client, values: { url: string; secret: string } | null) {
  await on.query('delete from vault.secrets where name = any($1)', [VAULT])
  if (!values) return
  await on.query('select vault.create_secret($1, $2)', [values.url, VAULT[0]])
  await on.query('select vault.create_secret($1, $2)', [values.secret, VAULT[1]])
}

/** Purchased credits, so that each test starts as many packs of up to 6 photos as it needs. */
async function grantCredits(userId: string, amount: number) {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, $2, 'purchase', 'grant', 'purchase:' || gen_random_uuid())`,
    [userId, amount],
  )
}

/** Stores `count` uploads of one draft. Their bytes start like a JPEG. */
async function seedPhotos(userId: string, count: number): Promise<string[]> {
  const draft = crypto.randomUUID()
  const paths: string[] = []
  for (let index = 0; index < count; index += 1) {
    const path = `${userId}/${draft}/${crypto.randomUUID()}`
    const { error } = await actors.admin.storage
      .from(RAW)
      .upload(path, new Uint8Array([0xff, 0xd8, 0xff, index]), { contentType: 'image/jpeg' })
    if (error) throw error
    paths.push(path)
  }
  return paths
}

/** Starts a pack as the start function does, and returns the vehicle ID. */
async function startPack(
  on: Client,
  userId: string,
  photos: string[],
  notes: string | null = null,
): Promise<string> {
  const { rows } = await on.query<{ id: string }>(
    `select (public.start_vehicle_pack($1, gen_random_uuid(), 'Peugeot 308', $2, 'bright_studio',
      false, $3)).id`,
    [userId, { ...SPECS, notes }, photos],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('the pack did not start')
  return id
}

async function tasksOf(vehicleId: string, on: Client = db): Promise<TaskRow[]> {
  const { rows } = await on.query<TaskRow>(
    `select id, kind, position, source_path, status, attempts, output_path
    from public.vehicle_pack_tasks where vehicle_id = $1
    order by kind desc, position`,
    [vehicleId],
  )
  return rows
}

async function vehicle(id: string): Promise<VehicleRow> {
  const { rows } = await db.query<VehicleRow>(
    'select id, status, generated_photos, ad_copy, photos_expire_at from public.vehicles where id = $1',
    [id],
  )
  const row = rows[0]
  if (!row) throw new Error('the vehicle does not exist')
  return row
}

async function refunds(vehicleId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.credit_ledger where vehicle_id = $1 and reason = 'refund'`,
    [vehicleId],
  )
  return rows[0]?.n ?? 0
}

async function outputs(userId: string, vehicleId: string): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects where bucket_id = $1 and name like $2 order by name`,
    [OUTPUTS, `${userId}/${vehicleId}/%`],
  )
  return rows.map(({ name }) => name)
}

/**
 * Waits until the pack leaves `processing`, and until no task is still running. The tasks of a failed
 * pack that did not start yet never start.
 */
async function finished(vehicleId: string): Promise<VehicleRow> {
  await expect
    .poll(
      async () => {
        const running = (await tasksOf(vehicleId)).some(({ status }) => status === 'running')
        return (await vehicle(vehicleId)).status !== 'processing' && !running
      },
      { timeout: PACK_TIMEOUT_MS, interval: 250 },
    )
    .toBe(true)
  return vehicle(vehicleId)
}

async function callWorker(headers: Record<string, string>, body: unknown) {
  const response = await fetch(`${inject('stack').apiUrl}/functions/v1/${WORKER}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as unknown }
}

async function accessToken(): Promise<string> {
  const { data } = await actors.userA.client.auth.getSession()
  return data.session?.access_token ?? ''
}

async function removeFiles(bucket: string, userIds: string[]) {
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = any($2)`,
    [bucket, userIds],
  )
  if (rows.length > 0) await actors.admin.storage.from(bucket).remove(rows.map(({ name }) => name))
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  const { rows } = await db.query<{ name: string; secret: string }>(
    'select name, decrypted_secret as secret from vault.decrypted_secrets where name = any($1)',
    [VAULT],
  )
  savedVault = rows
  // Without the worker in Vault, a pack has its tasks but nothing calls the worker.
  await setVault(db, null)
  await grantCredits(actors.userA.id, 100)
}, 60_000)

afterAll(async () => {
  await setVault(db, null)
  for (const { name, secret } of savedVault) {
    await db.query('select vault.create_secret($1, $2)', [secret, name])
  }
  const users = [actors.userA.id, actors.userB.id]
  await removeFiles(RAW, users)
  await removeFiles(OUTPUTS, users)
  await actors.cleanup()
  await db.end()
})

describe('dispatch', () => {
  /** Requests that pg_net has not sent yet. */
  async function queued() {
    const { rows } = await db.query<{
      url: string
      headers: Record<string, string>
      body: unknown
    }>(
      `select url, headers, convert_from(body, 'utf8')::jsonb as body
      from net.http_request_queue order by id`,
    )
    return rows
  }

  test('n photo tasks in order, one listing task, and n + 1 calls with the task ID', async () => {
    await rollBackAfter(db, async () => {
      await setVault(db, { url: 'https://worker.example.test/run', secret: 'secret-of-the-test' })
      const photos = [1, 2, 3].map(() => `${actors.userA.id}/${crypto.randomUUID()}/photo`)
      const before = await queued()

      const vehicleId = await startPack(db, actors.userA.id, photos)

      const tasks = await tasksOf(vehicleId)
      expect(
        tasks.map(({ kind, position, source_path, status, attempts }) => ({
          kind,
          position,
          source_path,
          status,
          attempts,
        })),
      ).toEqual([
        ...photos.map((path, position) => ({
          kind: 'photo',
          position,
          source_path: path,
          status: 'pending',
          attempts: 0,
        })),
        { kind: 'listing', position: null, source_path: null, status: 'pending', attempts: 0 },
      ])
      const added = (await queued()).slice(before.length)
      expect(added).toHaveLength(4)
      for (const request of added) {
        expect(request.url).toBe('https://worker.example.test/run')
        expect(request.headers).toMatchObject({ Authorization: 'Bearer secret-of-the-test' })
      }
      expect(added.map(({ body }) => body)).toEqual(
        expect.arrayContaining(tasks.map(({ id }) => ({ taskId: id }))),
      )
    })
  })

  test('if the debit raises, there is no task and no call', async () => {
    await rollBackAfter(db, async () => {
      await setVault(db, { url: 'https://worker.example.test/run', secret: 'secret-of-the-test' })
      const tasksBefore = await db.query('select id from public.vehicle_pack_tasks')
      const before = await queued()
      // userB keeps only the trial credit, which refuses 5 photos.
      const photos = [1, 2, 3, 4, 5].map(() => `${actors.userB.id}/${crypto.randomUUID()}/photo`)

      await db.query('savepoint start')
      await expect(startPack(db, actors.userB.id, photos)).rejects.toMatchObject({
        message: 'photo_limit',
      })
      await db.query('rollback to savepoint start')

      expect((await db.query('select id from public.vehicle_pack_tasks')).rows).toEqual(
        tasksBefore.rows,
      )
      expect(await queued()).toEqual(before)
    })
  })
})

describe('the worker', () => {
  let secret: string
  let vehicleId: string
  let listing: TaskRow

  beforeAll(async () => {
    secret = readLocalSecret()
    // Without Vault, nothing calls the worker: the test calls it.
    const photos = await seedPhotos(actors.userA.id, 1)
    vehicleId = await startPack(db, actors.userA.id, photos)
    const task = (await tasksOf(vehicleId)).find(({ kind }) => kind === 'listing')
    if (!task) throw new Error('no listing task')
    listing = task
  })

  test.each<[string, () => Promise<Record<string, string>>]>([
    ['without a header', async () => ({})],
    ['with a wrong secret', async () => ({ Authorization: `Bearer ${secret}x` })],
    [
      'with the publishable key',
      async () => {
        const key = inject('stack').publishableKey
        return { apikey: key, Authorization: `Bearer ${key}` }
      },
    ],
    ['with the JWT of a user', async () => ({ Authorization: `Bearer ${await accessToken()}` })],
  ])('%s, answers unauthorized and changes nothing', async (_, headers) => {
    const answer = await callWorker(await headers(), { taskId: listing.id })

    expect(answer).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect((await tasksOf(vehicleId)).map(({ status, attempts }) => [status, attempts])).toEqual([
      ['pending', 0],
      ['pending', 0],
    ])
    expect((await vehicle(vehicleId)).status).toBe('processing')
  })

  test('with the secret, accepts at once, processes in the background, then ignores a duplicate', async () => {
    const answer = await callWorker({ Authorization: `Bearer ${secret}` }, { taskId: listing.id })

    expect(answer.status).toBe(202)
    await expect
      .poll(async () => (await tasksOf(vehicleId)).find(({ kind }) => kind === 'listing')?.status, {
        timeout: PACK_TIMEOUT_MS,
      })
      .toBe('done')

    const again = await callWorker({ Authorization: `Bearer ${secret}` }, { taskId: listing.id })

    expect(again).toEqual({ status: 200, body: { ignored: true } })
  })

  test('a body without a task ID is refused', async () => {
    const answer = await callWorker({ Authorization: `Bearer ${secret}` }, { taskId: 'nope' })

    expect(answer).toEqual({ status: 400, body: { error: 'invalid_input' } })
  })
})

describe('a pack, with simulated providers', () => {
  beforeAll(async () => {
    await setVault(db, { url: LOCAL_WORKER_URL, secret: readLocalSecret() })
  })

  afterAll(async () => {
    await setVault(db, null)
  })

  test('6 photos in parallel: completed, outputs by position, a listing, 60 days, no refund', async () => {
    const userId = actors.userA.id
    const photos = await seedPhotos(userId, 6)

    const vehicleId = await startPack(db, userId, photos)
    const done = await finished(vehicleId)

    const expected = [0, 1, 2, 3, 4, 5].map((position) => `${userId}/${vehicleId}/${position}.jpg`)
    expect(done.status).toBe('completed')
    expect(done.generated_photos).toEqual(expected)
    expect(await outputs(userId, vehicleId)).toEqual(expected)
    expect(done.ad_copy).toEqual({
      title: expect.any(String),
      hook: expect.any(String),
      bullets: expect.any(Array),
      call_to_action: expect.any(String),
    })
    const days = ((done.photos_expire_at?.getTime() ?? 0) - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(59.9)
    expect(days).toBeLessThanOrEqual(60)
    expect((await tasksOf(vehicleId)).map(({ status, attempts }) => [status, attempts])).toEqual(
      Array.from({ length: 7 }, () => ['done', 1]),
    )
    expect(await refunds(vehicleId)).toBe(0)
  })

  test('a photo that fails once succeeds on its second attempt', async () => {
    const userId = actors.userA.id
    const photos = await seedPhotos(userId, 2)

    const vehicleId = await startPack(
      db,
      userId,
      photos,
      'Première main. [simulate:photo-fail-once]',
    )
    const done = await finished(vehicleId)

    expect(done.status).toBe('completed')
    const tasks = await tasksOf(vehicleId)
    expect(tasks.map(({ kind, position, attempts }) => [kind, position, attempts])).toEqual([
      ['photo', 0, 2],
      ['photo', 1, 1],
      ['listing', null, 1],
    ])
    expect(await refunds(vehicleId)).toBe(0)
  })

  test('a photo that fails twice fails the pack: one refund, no output', async () => {
    const userId = actors.userA.id
    const photos = await seedPhotos(userId, 3)

    const vehicleId = await startPack(db, userId, photos, '[simulate:photo-fail]')
    const done = await finished(vehicleId)

    expect(done.status).toBe('failed')
    expect(done.generated_photos).toEqual([])
    const photo0 = (await tasksOf(vehicleId)).find(({ position }) => position === 0)
    expect(photo0).toMatchObject({ status: 'failed', attempts: 2, output_path: null })
    expect(await refunds(vehicleId)).toBe(1)
    await expect.poll(() => outputs(userId, vehicleId), { timeout: 10_000 }).toEqual([])
  })

  test('a listing that fails twice fails the pack: one refund, outputs deleted', async () => {
    const userId = actors.userA.id
    const photos = await seedPhotos(userId, 4)

    const vehicleId = await startPack(db, userId, photos, 'Première main. [simulate:listing-fail]')
    const done = await finished(vehicleId)

    expect(done.status).toBe('failed')
    expect(done.ad_copy).toBeNull()
    const task = (await tasksOf(vehicleId)).find(({ kind }) => kind === 'listing')
    expect(task).toMatchObject({ status: 'failed', attempts: 2 })
    expect(await refunds(vehicleId)).toBe(1)
    await expect.poll(() => outputs(userId, vehicleId), { timeout: 10_000 }).toEqual([])
  })
})

describe('completion, sweep and late results', () => {
  let other: Client
  let jobId: number

  /** A pack whose tasks nobody runs: Vault is empty. */
  async function idlePack(photos = 1) {
    const paths = Array.from(
      { length: photos },
      () => `${actors.userA.id}/${crypto.randomUUID()}/photo`,
    )
    const vehicleId = await startPack(db, actors.userA.id, paths)
    const tasks = await tasksOf(vehicleId)
    const photo = tasks.find(({ kind }) => kind === 'photo')
    const listing = tasks.find(({ kind }) => kind === 'listing')
    if (!photo || !listing) throw new Error('the tasks are missing')
    return { vehicleId, photo: photo.id, listing: listing.id }
  }

  async function claim(taskId: string, on: Client = db) {
    const { rows } = await on.query('select * from public.claim_vehicle_task($1)', [taskId])
    return rows
  }

  async function complete(
    taskId: string,
    succeeded: boolean,
    { output = null as string | null, adCopy = null as object | null } = {},
    on: Client = db,
  ): Promise<Outcome> {
    const { rows } = await on.query<{ outcome: Outcome }>(
      `select public.complete_vehicle_task($1, $2, $3, $4, '{}'::jsonb, 1) as outcome`,
      [taskId, succeeded, output, adCopy],
    )
    const outcome = rows[0]?.outcome
    if (!outcome) throw new Error('no outcome')
    return outcome
  }

  async function sweep(on: Client = db): Promise<number> {
    const { rows } = await on.query<{ n: number }>('select public.fail_stuck_vehicle_packs() as n')
    return rows[0]?.n ?? 0
  }

  async function age(vehicleId: string, minutes: number) {
    await db.query(
      `update public.vehicles set created_at = now() - make_interval(mins => $2) where id = $1`,
      [vehicleId, minutes],
    )
  }

  /**
   * Resolves once the backend `pid` waits for a lock that `db` holds. It reads `pg_locks`, which is not
   * cached for the open transaction of `db` like `pg_stat_activity`, and never asks the waiting
   * connection, which answers nothing until the lock is released.
   */
  async function waitForLock(pid: number) {
    await expect
      .poll(async () => {
        const { rows: waiting } = await db.query(
          'select 1 from pg_locks where pid = $1 and not granted',
          [pid],
        )
        return waiting.length
      })
      .toBeGreaterThan(0)
  }

  /** Runs `first` in an open transaction of `db`, then `second` on another connection, then commits. */
  async function race<A, B>(
    first: (on: Client) => Promise<A>,
    second: (on: Client) => Promise<B>,
  ): Promise<[A, B]> {
    const otherPid = (await other.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]
    if (!otherPid) throw new Error('no backend')
    await db.query('begin')
    let a: A
    try {
      a = await first(db)
    } catch (error) {
      await db.query('rollback')
      throw error
    }
    const pending = second(other)
    try {
      await waitForLock(otherPid.pid)
    } finally {
      await db.query('commit')
    }
    return [a, await pending]
  }

  beforeAll(async () => {
    other = new Client({ connectionString: inject('stack').dbUrl })
    await other.connect()
    // The scheduled sweep would race with the tests: they run it themselves.
    const { rows } = await db.query<{ jobid: number }>(
      `select jobid from cron.job where jobname = 'fail-stuck-vehicle-packs'`,
    )
    const id = rows[0]?.jobid
    if (id === undefined) throw new Error('the job fail-stuck-vehicle-packs does not exist')
    jobId = id
    await db.query('select cron.alter_job($1, active := false)', [jobId])
  })

  afterAll(async () => {
    if (jobId !== undefined) await db.query('select cron.alter_job($1, active := true)', [jobId])
    await other?.end()
  })

  test('a task is claimed once', async () => {
    const pack = await idlePack()

    expect(await claim(pack.photo)).toHaveLength(1)
    expect(await claim(pack.photo)).toEqual([])
  })

  test('the last task completes the pack, under its lock', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await claim(pack.listing)
    const adCopy = { title: 't', hook: 'h', bullets: ['b'], call_to_action: 'c' }

    expect(await complete(pack.listing, true, { adCopy })).toBe('waiting')
    expect(await complete(pack.photo, true, { output: 'out/0.jpg' })).toBe('completed')

    expect(await vehicle(pack.vehicleId)).toMatchObject({
      status: 'completed',
      generated_photos: ['out/0.jpg'],
      ad_copy: adCopy,
    })
    expect(await complete(pack.photo, true, { output: 'out/0.jpg' })).toBe('ignored')
  })

  test('a failed task fails the pack and refunds once', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await claim(pack.listing)

    expect(await complete(pack.photo, false)).toBe('failed')
    expect(await complete(pack.listing, false)).toBe('ignored')

    expect((await vehicle(pack.vehicleId)).status).toBe('failed')
    expect(await refunds(pack.vehicleId)).toBe(1)
  })

  test('a pack processing for 5 minutes is failed and refunded once; a second run adds nothing', async () => {
    const stuck = await idlePack()
    const recent = await idlePack()

    await rollBackAfter(db, async () => {
      await age(stuck.vehicleId, 5)
      await age(recent.vehicleId, 4)

      expect(await sweep()).toBeGreaterThanOrEqual(1)
      expect(await sweep()).toBe(0)

      expect((await vehicle(stuck.vehicleId)).status).toBe('failed')
      expect(await refunds(stuck.vehicleId)).toBe(1)
      expect((await vehicle(recent.vehicleId)).status).toBe('processing')
      expect(await refunds(recent.vehicleId)).toBe(0)
    })
  })

  test('a late result after the sweep is ignored', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await age(pack.vehicleId, 6)
    await sweep()

    expect(await complete(pack.photo, true, { output: 'out/0.jpg' })).toBe('ignored')

    expect(await vehicle(pack.vehicleId)).toMatchObject({ status: 'failed', generated_photos: [] })
    expect(await refunds(pack.vehicleId)).toBe(1)
  })

  test('a failing task, then the sweep, in parallel: one refund', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await age(pack.vehicleId, 6)

    const [outcome] = await race(
      (on) => complete(pack.photo, false, {}, on),
      (on) => sweep(on),
    )

    expect(outcome).toBe('failed')
    expect((await vehicle(pack.vehicleId)).status).toBe('failed')
    expect(await refunds(pack.vehicleId)).toBe(1)
  })

  test('the sweep, then a failing task, in parallel: one refund', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await age(pack.vehicleId, 6)

    const [, outcome] = await race(
      (on) => sweep(on),
      (on) => complete(pack.photo, false, {}, on),
    )

    expect(outcome).toBe('ignored')
    expect((await vehicle(pack.vehicleId)).status).toBe('failed')
    expect(await refunds(pack.vehicleId)).toBe(1)
  })

  test('the completion, then the sweep, in parallel: completed, no refund', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await claim(pack.listing)
    await complete(pack.listing, true, { adCopy: { title: 't' } })
    await age(pack.vehicleId, 6)

    const [outcome] = await race(
      (on) => complete(pack.photo, true, { output: 'out/0.jpg' }, on),
      (on) => sweep(on),
    )

    expect(outcome).toBe('completed')
    expect((await vehicle(pack.vehicleId)).status).toBe('completed')
    expect(await refunds(pack.vehicleId)).toBe(0)
  })

  test('the sweep, then the completion, in parallel: failed, one refund', async () => {
    const pack = await idlePack()
    await claim(pack.photo)
    await claim(pack.listing)
    await complete(pack.listing, true, { adCopy: { title: 't' } })
    await age(pack.vehicleId, 6)

    const [, outcome] = await race(
      (on) => sweep(on),
      (on) => complete(pack.photo, true, { output: 'out/0.jpg' }, on),
    )

    expect(outcome).toBe('ignored')
    expect(await vehicle(pack.vehicleId)).toMatchObject({ status: 'failed', generated_photos: [] })
    expect(await refunds(pack.vehicleId)).toBe(1)
  })

  test.each([
    ['completed', 'processing'],
    ['completed', 'failed'],
    ['failed', 'processing'],
    ['failed', 'completed'],
  ])('a vehicle %s never becomes %s', async (from, to) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.vehicles (user_id, idempotency_key, specs, original_photos, status)
      values ($1, gen_random_uuid(), '{}', array['p'], $2) returning id`,
      [actors.userA.id, from],
    )
    const id = rows[0]?.id

    await expect(
      db.query('update public.vehicles set status = $2 where id = $1', [id, to]),
    ).rejects.toThrow()
    expect((await vehicle(id ?? '')).status).toBe(from)
  })
})

describe('access', () => {
  test('no client reads or writes the tasks: A, B and the visitor are denied', async () => {
    const pack = await startPack(db, actors.userA.id, [
      `${actors.userA.id}/${crypto.randomUUID()}/p`,
    ])
    const before = await tasksOf(pack)

    const answers = [
      await actors.userA.client.from('vehicle_pack_tasks').select(),
      await actors.userB.client.from('vehicle_pack_tasks').select(),
      await actors.anonymous.from('vehicle_pack_tasks').select(),
      await actors.userA.client
        .from('vehicle_pack_tasks')
        .update({ status: 'done' })
        .eq('vehicle_id', pack),
      await actors.userB.client.from('vehicle_pack_tasks').delete().eq('vehicle_id', pack),
      await actors.userA.client
        .from('vehicle_pack_tasks')
        .insert({ vehicle_id: pack, kind: 'photo', position: 9 }),
    ]

    expect(answers.map(({ error }) => error?.code)).toEqual(Array(6).fill('42501'))
    expect(await tasksOf(pack)).toEqual(before)
  })

  test('the service role selects, inserts and updates the tasks, and deletes nothing', async () => {
    const { rows } = await db.query(
      `select privilege, has_table_privilege('service_role', 'public.vehicle_pack_tasks', privilege) as granted
      from unnest(array['select', 'insert', 'update', 'delete']) as privilege`,
    )
    expect(rows).toEqual([
      { privilege: 'select', granted: true },
      { privilege: 'insert', granted: true },
      { privilege: 'update', granted: true },
      { privilege: 'delete', granted: false },
    ])
  })

  test.each([
    ['public.claim_vehicle_task(uuid)', true],
    ['public.complete_vehicle_task(uuid, boolean, text, jsonb, jsonb, integer)', true],
    ['public.fail_stuck_vehicle_packs()', true],
    ['public.dispatch_vehicle_pack_tasks()', false],
  ])('clients cannot execute %s', async (signature, serviceRole) => {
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

  test('the sweep runs every minute, in SQL', async () => {
    const { rows } = await db.query(
      `select schedule, command, active from cron.job where jobname = 'fail-stuck-vehicle-packs'`,
    )
    expect(rows).toEqual([
      { schedule: '* * * * *', command: 'select public.fail_stuck_vehicle_packs()', active: true },
    ])
  })
})

describe('the runner, with Supabase and the providers replaced', () => {
  const TASK: Task = {
    id: crypto.randomUUID(),
    vehicleId: crypto.randomUUID(),
    owner: crypto.randomUUID(),
    kind: 'photo',
    position: 0,
    sourcePath: 'owner/draft/photo-of-the-test',
    title: 'Peugeot 308',
    specs: { ...SPECS, notes: 'Appelez Jean au 06 12 34 56 78' },
    preset: 'bright_studio',
    maskPlate: true,
    garageName: 'Garage du Test',
    garagePhone: null,
    bodyStyle: null,
    color: null,
  }

  interface Fake {
    deps: Deps
    uploads: string[]
    completed: Result[]
    signals: AbortSignal[]
  }

  function fake(
    process: (signal: AbortSignal) => Promise<Uint8Array>,
    outcome: Outcome = 'failed',
  ): Fake {
    const uploads: string[] = []
    const completed: Result[] = []
    const signals: AbortSignal[] = []
    const deps: Deps = {
      store: {
        claim: async () => TASK,
        download: async () => new Uint8Array([1, 2, 3]),
        upload: async (path) => {
          uploads.push(path)
        },
        remove: async () => {},
        removeOutputs: async () => {},
        complete: async (_, result) => {
          completed.push(result)
          return outcome
        },
      },
      providers: () => ({
        image: {
          process: async ({ signal }) => {
            signals.push(signal)
            return { image: await process(signal), usage: {} }
          },
        },
        listing: { write: async () => ({ adCopy: { title: 't' }, usage: {} }) },
      }),
    }
    return { deps, uploads, completed, signals }
  }

  function spyLogs() {
    const spies = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')]
    spies.forEach((spy) => spy.mockImplementation(() => {}))
    return {
      lines: () => spies.flatMap((spy) => spy.mock.calls.map((call) => call.join(' '))),
      restore: () => spies.forEach((spy) => spy.mockRestore()),
    }
  }

  test('a provider error that echoes the input is logged as a code, without the input', async () => {
    const echo = `400 Bad Request: ${JSON.stringify(TASK)}`
    const { deps, uploads, completed } = fake(async () => {
      throw new ProviderError('provider_error', echo)
    })
    const logs = spyLogs()

    try {
      await runTask(TASK, deps, Date.now() + 10_000)

      expect(uploads).toEqual([])
      expect(completed).toEqual([expect.objectContaining({ succeeded: false, attempts: 2 })])
      const lines = logs.lines()
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines) {
        const entry = JSON.parse(line) as Record<string, unknown>
        expect(
          Object.keys(entry).every((key) => ['error', 'status', 'kind', 'duration'].includes(key)),
        ).toBe(true)
        for (const secret of [
          'Bad Request',
          TASK.sourcePath ?? '',
          TASK.owner,
          'Jean',
          'Garage du Test',
        ]) {
          expect(line).not.toContain(secret)
        }
      }
    } finally {
      logs.restore()
    }
  })

  test('the deadline aborts the provider call, and no retry starts after it', async () => {
    const { deps, uploads, completed, signals } = fake(
      (signal) =>
        new Promise<Uint8Array>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const logs = spyLogs()

    try {
      await runTask(TASK, deps, Date.now() + 100)
    } finally {
      logs.restore()
    }

    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(uploads).toEqual([])
    expect(completed).toEqual([expect.objectContaining({ succeeded: false, attempts: 1 })])
  })

  test('a late result deletes its own output', async () => {
    const { deps, uploads } = fake(async () => new Uint8Array([9]), 'ignored')
    const removed: string[] = []
    deps.store.remove = async (path) => {
      removed.push(path)
    }
    const logs = spyLogs()

    try {
      expect(await runTask(TASK, deps, Date.now() + 10_000)).toBe('ignored')
    } finally {
      logs.restore()
    }

    const path = `${TASK.owner}/${TASK.vehicleId}/0.jpg`
    expect(uploads).toEqual([path])
    expect(removed).toEqual([path])
  })

  test('without the secret, the handler refuses every call and claims nothing', async () => {
    const { deps } = fake(async () => new Uint8Array())
    let claimed = false
    deps.store.claim = async () => {
      claimed = true
      return TASK
    }
    const logs = spyLogs()

    try {
      const response = await handleTask(
        new Request('https://functions.example.test/vehicle-pack-task', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' },
          body: JSON.stringify({ taskId: TASK.id }),
        }),
        { ...deps, secret: '', waitUntil: () => {} },
      )
      expect(response.status).toBe(401)
    } finally {
      logs.restore()
    }
    expect(claimed).toBe(false)
  })
})
