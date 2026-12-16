import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  BATCH_SIZE,
  handleCleanup,
  type Store,
} from '../../supabase/functions/raw-uploads-cleanup/cleanup.ts'
import { createTestActors, type TestActors } from './support/actors'
import { readLocalSecret, runCleanup, withSecret } from './support/cleanup'
import { openDatabase, rollBackAfter } from './support/database'

const BUCKET = 'raw-uploads'
const OTHER_BUCKET = 'garage-logos'

// A 1 × 1 transparent PNG: the content does not matter, only the age and the bucket.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  ),
  (char) => char.charCodeAt(0),
)

let db: Client
let actors: TestActors

/** Stores a file as the administrator, then sets its server creation time `hours` ago. */
async function seed(bucket: string, hours: number): Promise<string> {
  const path = `${actors.userA.id}/${crypto.randomUUID()}/${crypto.randomUUID()}`
  const { error } = await actors.admin.storage
    .from(bucket)
    .upload(path, PNG, { contentType: 'image/png' })
  if (error) throw error
  // Local only: the test database connection is the only way to age a file.
  await db.query(
    `update storage.objects set created_at = now() - make_interval(hours => $3)
    where bucket_id = $1 and name = $2`,
    [bucket, path, hours],
  )
  return path
}

async function exists(bucket: string, path: string): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from storage.objects where bucket_id = $1 and name = $2',
    [bucket, path],
  )
  return rows.length === 1
}

/** Every file of the test user, in both buckets. */
async function clear() {
  for (const bucket of [BUCKET, OTHER_BUCKET]) {
    const { rows } = await db.query<{ name: string }>(
      `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = $2`,
      [bucket, actors.userA.id],
    )
    if (rows.length === 0) continue
    const { error } = await actors.admin.storage.from(bucket).remove(rows.map(({ name }) => name))
    if (error) throw error
  }
}

async function accessToken(): Promise<string> {
  const { data } = await actors.userA.client.auth.getSession()
  return data.session?.access_token ?? ''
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

describe('the cleanup', () => {
  beforeEach(async () => {
    await clear()
    // Old files that an earlier run left on the local stack would change the count.
    expect((await runCleanup(withSecret())).status).toBe(200)
  })

  test('deletes the files of raw-uploads older than 24 hours, and keeps the others', async () => {
    const old = [await seed(BUCKET, 25), await seed(BUCKET, 48)]
    const recent = await seed(BUCKET, 23)
    const otherBucket = await seed(OTHER_BUCKET, 48)

    const answer = await runCleanup(withSecret())

    expect(answer).toEqual({ status: 200, body: { deleted: 2 } })
    for (const path of old) expect(await exists(BUCKET, path)).toBe(false)
    expect(await exists(BUCKET, recent)).toBe(true)
    expect(await exists(OTHER_BUCKET, otherBucket)).toBe(true)
  })

  test('a second run deletes nothing more', async () => {
    await seed(BUCKET, 25)
    const recent = await seed(BUCKET, 23)

    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 1 } })
    expect(await runCleanup(withSecret())).toEqual({ status: 200, body: { deleted: 0 } })
    expect(await exists(BUCKET, recent)).toBe(true)
  })

  test('keeps the files in use', async () => {
    const inUse = await seed(BUCKET, 48)
    const unused = await seed(BUCKET, 48)
    const { rows } = await db.query<{ definition: string }>(
      `select pg_get_functiondef('public.raw_upload_paths_in_use()'::regprocedure) as definition`,
    )
    const original = rows[0]?.definition
    if (!original) throw new Error('public.raw_upload_paths_in_use() does not exist')

    try {
      await db.query(`create or replace function public.raw_upload_paths_in_use()
        returns setof text language sql stable security invoker set search_path = ''
        as $$ select '${inUse}'::text $$`)

      const answer = await runCleanup(withSecret())

      expect(answer).toEqual({ status: 200, body: { deleted: 1 } })
      expect(await exists(BUCKET, inUse)).toBe(true)
      expect(await exists(BUCKET, unused)).toBe(false)
    } finally {
      await db.query(original)
    }
  })

  test.each<[string, () => Promise<Record<string, string>>]>([
    ['without a secret', async () => ({})],
    ['with a wrong secret', async () => ({ 'X-Cleanup-Secret': `${readLocalSecret()}x` })],
    ['with an empty secret', async () => ({ 'X-Cleanup-Secret': '' })],
    ['with the JWT of a user', async () => ({ Authorization: `Bearer ${await accessToken()}` })],
  ])('%s, answers unauthorized and deletes nothing', async (_, headers) => {
    const old = await seed(BUCKET, 25)

    const answer = await runCleanup(await headers())

    expect(answer).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect(await exists(BUCKET, old)).toBe(true)
  })
})

describe('the database functions', () => {
  test.each(['public.raw_upload_paths_in_use()', 'public.raw_uploads_to_delete(interval)'])(
    'only the service role executes %s',
    async (signature) => {
      const { rows } = await db.query<Record<string, boolean>>(
        `select
        has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
        has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
        has_function_privilege('service_role', $1::regprocedure, 'execute') as service_role`,
        [signature],
      )
      expect(rows).toEqual([{ anon: false, authenticated: false, service_role: true }])
    },
  )

  test('nothing is in use until the vehicles exist', async () => {
    const { rows } = await db.query('select * from public.raw_upload_paths_in_use()')
    expect(rows).toEqual([])
  })
})

describe('the schedule', () => {
  async function readJob() {
    const { rows } = await db.query<{ schedule: string; command: string; active: boolean }>(
      `select schedule, command, active from cron.job where jobname = 'raw-uploads-cleanup'`,
    )
    return rows
  }

  /** Requests that pg_net has not sent yet, made by this transaction. */
  async function queuedRequests() {
    const { rows } = await db.query<{
      method: string
      url: string
      headers: Record<string, string>
    }>('select method, url, headers from net.http_request_queue order by id')
    return rows
  }

  test('runs every hour, at minute 17', async () => {
    expect(await readJob()).toEqual([
      { schedule: '17 * * * *', command: expect.any(String), active: true },
    ])
  })

  test('calls the function with the URL and the secret of Vault', async () => {
    const [job] = await readJob()
    if (!job) throw new Error('the job raw-uploads-cleanup does not exist')

    await rollBackAfter(db, async () => {
      await db.query(`delete from vault.secrets where name in
        ('raw_uploads_cleanup_url', 'raw_uploads_cleanup_secret')`)
      await db.query(`select vault.create_secret('https://cleanup.example.test/run',
        'raw_uploads_cleanup_url')`)
      await db.query(
        `select vault.create_secret('secret-of-the-test', 'raw_uploads_cleanup_secret')`,
      )
      const before = await queuedRequests()

      await db.query(job.command)

      const added = (await queuedRequests()).slice(before.length)
      expect(added).toEqual([
        {
          method: 'POST',
          url: 'https://cleanup.example.test/run',
          headers: expect.objectContaining({ 'X-Cleanup-Secret': 'secret-of-the-test' }),
        },
      ])
    })
  })

  test.each([
    ['the URL', 'raw_uploads_cleanup_url'],
    ['the secret', 'raw_uploads_cleanup_secret'],
  ])('does nothing without %s in Vault', async (_, missing) => {
    const [job] = await readJob()
    if (!job) throw new Error('the job raw-uploads-cleanup does not exist')

    await rollBackAfter(db, async () => {
      await db.query(`delete from vault.secrets where name in
        ('raw_uploads_cleanup_url', 'raw_uploads_cleanup_secret')`)
      await db.query(`select vault.create_secret('https://cleanup.example.test/run',
        'raw_uploads_cleanup_url')`)
      await db.query(
        `select vault.create_secret('secret-of-the-test', 'raw_uploads_cleanup_secret')`,
      )
      await db.query('delete from vault.secrets where name = $1', [missing])
      const before = await queuedRequests()

      await db.query(job.command)

      expect(await queuedRequests()).toEqual(before)
    })
  })
})

describe('the handler, with Supabase replaced', () => {
  const request = (secret = 'secret-of-the-test') =>
    new Request('https://functions.example.test/raw-uploads-cleanup', {
      method: 'POST',
      headers: { 'X-Cleanup-Secret': secret },
    })
  const names = (count: number) =>
    Array.from({ length: count }, (_, index) => `owner-${index}/draft/photo`)

  test(`removes the files in batches of ${BATCH_SIZE}`, async () => {
    const batches: string[][] = []
    const store: Store = {
      listExpired: async () => names(250),
      remove: async (batch) => {
        batches.push(batch)
        return batch.length
      },
    }

    const response = await handleCleanup(request(), [store], 'secret-of-the-test')

    expect(await response.json()).toEqual({ deleted: 250 })
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 50])
    expect(batches.flat()).toEqual(names(250))
  })

  test.each<[string, Partial<Store>]>([
    [
      'while listing the files',
      {
        listExpired: async () => {
          throw new Error('list failed for owner-1/draft/photo')
        },
      },
    ],
    [
      'while removing a batch',
      {
        remove: async () => {
          throw new Error('remove failed for owner-1/draft/photo')
        },
      },
    ],
  ])('%s answers unexpected, and logs only the code', async (_, failing) => {
    const store: Store = {
      listExpired: async () => names(3),
      remove: async (batch) => batch.length,
      ...failing,
    }
    const logs = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')]
    logs.forEach((spy) => spy.mockImplementation(() => {}))

    try {
      const response = await handleCleanup(request(), [store], 'secret-of-the-test')

      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'unexpected' })
      const [error, log, warn] = logs.map((spy) => spy.mock.calls)
      expect(error).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
      expect(log).toEqual([])
      expect(warn).toEqual([])
    } finally {
      logs.forEach((spy) => spy.mockRestore())
    }
  })

  test('a function without its secret refuses every call', async () => {
    let listed = false
    const store: Store = {
      listExpired: async () => {
        listed = true
        return []
      },
      remove: async () => 0,
    }

    const response = await handleCleanup(request(''), [store], '')

    expect(response.status).toBe(401)
    expect(listed).toBe(false)
  })
})

describe('the cleanup of the demo files', () => {
  const DEMO = 'demo'
  // The two markers of a JPEG: the content does not matter, only the age.
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
  const seeded: string[] = []

  /** Stores a demo file as the function will, `<attempt id>.jpg`, created `hours` ago. */
  async function seedDemo(hours: number): Promise<string> {
    const path = `${crypto.randomUUID()}.jpg`
    const { error } = await actors.admin.storage
      .from(DEMO)
      .upload(path, JPEG, { contentType: 'image/jpeg' })
    if (error) throw error
    seeded.push(path)
    await db.query(
      `update storage.objects set created_at = now() - make_interval(hours => $3)
      where bucket_id = $1 and name = $2`,
      [DEMO, path, hours],
    )
    return path
  }

  afterAll(async () => {
    if (seeded.length > 0) await actors.admin.storage.from(DEMO).remove(seeded)
  })

  test('deletes the demo files older than 24 hours, and keeps the newer ones', async () => {
    await clear()
    expect((await runCleanup(withSecret())).status).toBe(200)
    const old = [await seedDemo(25), await seedDemo(48)]
    const recent = await seedDemo(23)

    const answer = await runCleanup(withSecret())

    expect(answer).toEqual({ status: 200, body: { deleted: 2 } })
    for (const path of old) expect(await exists(DEMO, path)).toBe(false)
    expect(await exists(DEMO, recent)).toBe(true)
  })

  test('lists at most the 1000 oldest demo files, the oldest first', async () => {
    await rollBackAfter(db, async () => {
      await db.query(
        `insert into storage.objects (bucket_id, name, created_at)
        select 'demo', 'probe-' || n || '.jpg', now() - make_interval(years => 10, hours => n)
        from generate_series(1, 1001) as n`,
      )

      const { rows } = await db.query<{ name: string }>(
        `select * from public.demo_files_to_delete('24 hours') as name`,
      )

      expect(rows).toHaveLength(1000)
      expect(rows[0]?.name).toBe('probe-1001.jpg')
      expect(rows.some(({ name }) => !name.startsWith('probe-'))).toBe(false)
    })
  })
})
