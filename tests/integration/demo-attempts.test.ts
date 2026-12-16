import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { inject } from 'vitest'

import {
  clientIpHmac,
  ipHmac,
  normalizeIp,
  readClientIp,
} from '../../supabase/functions/demo-preview/client-ip.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'

// Large enough that the other tests never reach it.
const NO_CAP = 1_000_000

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

/** A random HMAC: one new IP per call. */
function newIp(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const reserve = (ip: string, cap = NO_CAP, client: Client = db) =>
  client.query<{ id: string }>('select public.reserve_demo_attempt($1, $2) as id', [ip, cap])

async function reserveId(ip: string, cap = NO_CAP): Promise<string> {
  const { rows } = await reserve(ip, cap)
  const id = rows[0]?.id
  if (!id) throw new Error('No attempt was reserved')
  return id
}

/** Adds an attempt of the given status, created `age` ago (a Postgres interval). */
async function insertAttempt(ip: string, status: string, age: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.demo_attempts (ip_hmac, status, created_at)
    values ($1, $2, now() - $3::interval) returning id`,
    [ip, status, age],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No attempt was inserted')
  return id
}

async function attemptsOf(ip: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'select count(*)::int as n from public.demo_attempts where ip_hmac = $1',
    [ip],
  )
  return rows[0]?.n ?? 0
}

describe('the table', () => {
  test('has exactly the five columns', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'demo_attempts' order by ordinal_position`,
    )

    expect(rows.map(({ column_name }) => column_name)).toEqual([
      'id',
      'ip_hmac',
      'status',
      'created_at',
      'campaign',
    ])
  })

  test.each([
    ['an HMAC that is not 64 lowercase hex digits', '192.0.2.1', 'processing'],
    ['an unknown status', newIp(), 'done'],
  ])('refuses %s', async (_, ip, status) => {
    await expect(
      rollBackAfter(db, () =>
        db.query('insert into public.demo_attempts (ip_hmac, status) values ($1, $2)', [
          ip,
          status,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })
})

describe('the reservation', () => {
  test('of two parallel calls for one IP, one gets an id and the other demo_in_progress', async () => {
    const ip = newIp()
    const { dbUrl } = inject('stack')
    const clients = [
      new Client({ connectionString: dbUrl }),
      new Client({ connectionString: dbUrl }),
    ]
    await Promise.all(clients.map((client) => client.connect()))

    try {
      const results = await Promise.allSettled(clients.map((client) => reserve(ip, NO_CAP, client)))

      const fulfilled = results.filter((result) => result.status === 'fulfilled')
      const rejected = results.filter((result) => result.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ message: 'demo_in_progress' }) },
      ])
      expect(await attemptsOf(ip)).toBe(1)
    } finally {
      await db.query('delete from public.demo_attempts where ip_hmac = $1', [ip])
      await Promise.all(clients.map((client) => client.end()))
    }
  })

  test('a new IP gets a processing attempt', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()

      const id = await reserveId(ip)

      const { rows } = await db.query(
        'select ip_hmac, status from public.demo_attempts where id = $1',
        [id],
      )
      expect(rows).toEqual([{ ip_hmac: ip, status: 'processing' }])
    })
  })

  test('a failure does not use the demo', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'failed', '1 hour')

      expect(await reserveId(ip)).toEqual(expect.any(String))
    })
  })

  test('the 3rd request in 24 hours raises demo_limit and adds no row', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'failed', '20 hours')
      await insertAttempt(ip, 'failed', '1 hour')

      await expect(reserve(ip)).rejects.toMatchObject({ message: 'demo_limit' })
    })
    // The rejected call aborted the transaction above: check the count in a new one.
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'failed', '20 hours')
      await insertAttempt(ip, 'processing', '10 minutes')
      await db.query('savepoint before_reserve')
      await expect(reserve(ip)).rejects.toMatchObject({ message: 'demo_limit' })
      await db.query('rollback to savepoint before_reserve')

      expect(await attemptsOf(ip)).toBe(2)
    })
  })

  test('requests older than 24 hours no longer count', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'failed', '25 hours')
      await insertAttempt(ip, 'failed', '1 hour')

      expect(await reserveId(ip)).toEqual(expect.any(String))
    })
  })

  test('a success 23 hours ago raises demo_used', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'succeeded', '23 hours')

      await expect(reserve(ip)).rejects.toMatchObject({ message: 'demo_used' })
    })
  })

  test('a success 25 hours ago no longer counts', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'succeeded', '25 hours')

      expect(await reserveId(ip)).toEqual(expect.any(String))
    })
  })

  test('an attempt in progress for less than 5 minutes raises demo_in_progress', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'processing', '4 minutes')

      await expect(reserve(ip)).rejects.toMatchObject({ message: 'demo_in_progress' })
    })
  })

  test('an attempt in progress for 6 minutes counts as a request, not a success', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      await insertAttempt(ip, 'processing', '6 minutes')

      expect(await reserveId(ip)).toEqual(expect.any(String))
      expect(await attemptsOf(ip)).toBe(2)
    })
  })

  test('the daily cap counts the attempts of every IP, failures included', async () => {
    await rollBackAfter(db, async () => {
      await db.query('delete from public.demo_attempts')
      await insertAttempt(newIp(), 'failed', '2 hours')
      await insertAttempt(newIp(), 'succeeded', '1 hour')
      await insertAttempt(newIp(), 'succeeded', '25 hours')

      await expect(reserve(newIp(), 2)).rejects.toMatchObject({ message: 'daily_cap_reached' })
    })
    await rollBackAfter(db, async () => {
      await db.query('delete from public.demo_attempts')
      await insertAttempt(newIp(), 'failed', '2 hours')
      await insertAttempt(newIp(), 'succeeded', '25 hours')

      expect(await reserveId(newIp(), 2)).toEqual(expect.any(String))
    })
  })

  test.each<[string, number | null]>([
    ['0 turns the demo off', 0],
    ['null refuses every reservation', null],
    ['a negative cap refuses every reservation', -1],
  ])('a daily cap of %s', async (_, cap) => {
    await rollBackAfter(db, async () => {
      await db.query('delete from public.demo_attempts')

      await expect(
        db.query('select public.reserve_demo_attempt($1, $2)', [newIp(), cap]),
      ).rejects.toMatchObject({ message: 'daily_cap_reached' })
    })
  })
})

describe('the end of an attempt', () => {
  test.each<[boolean, string]>([
    [true, 'succeeded'],
    [false, 'failed'],
  ])('succeeded %s writes %s once', async (succeeded, status) => {
    await rollBackAfter(db, async () => {
      const id = await reserveId(newIp())

      const first = await db.query('select public.finish_demo_attempt($1, $2) as done', [
        id,
        succeeded,
      ])
      const second = await db.query('select public.finish_demo_attempt($1, $2) as done', [
        id,
        !succeeded,
      ])

      expect(first.rows).toEqual([{ done: true }])
      expect(second.rows).toEqual([{ done: false }])
      const { rows } = await db.query('select status from public.demo_attempts where id = $1', [id])
      expect(rows).toEqual([{ status }])
    })
  })

  test('an unknown attempt returns false', async () => {
    const { rows } = await db.query('select public.finish_demo_attempt($1, true) as done', [
      crypto.randomUUID(),
    ])
    expect(rows).toEqual([{ done: false }])
  })
})

describe('the purge', () => {
  test('deletes the attempts of 24 hours or more, and keeps the newer ones', async () => {
    await rollBackAfter(db, async () => {
      const ip = newIp()
      const old = [
        await insertAttempt(ip, 'succeeded', '25 hours'),
        await insertAttempt(ip, 'failed', '24 hours'),
      ]
      const recent = await insertAttempt(ip, 'succeeded', '23 hours')

      const { rows } = await db.query<{ deleted: number }>(
        'select public.purge_demo_attempts() as deleted',
      )

      expect(rows[0]?.deleted).toBeGreaterThanOrEqual(old.length)
      const left = await db.query<{ id: string }>(
        'select id from public.demo_attempts where ip_hmac = $1',
        [ip],
      )
      expect(left.rows).toEqual([{ id: recent }])
    })
  })

  test('runs every hour, at minute 23, in SQL only', async () => {
    const { rows } = await db.query(
      `select schedule, command, active from cron.job where jobname = 'purge-demo-attempts'`,
    )

    expect(rows).toEqual([
      { schedule: '23 * * * *', command: 'select public.purge_demo_attempts()', active: true },
    ])
  })
})

describe('no raw IP', () => {
  const ADDRESSES = ['192.0.2.44', '2001:db8:44:2::7']
  const SECRET = 'local-only-demo-ip-secret' // gitleaks:allow

  test('is stored, named or logged', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    )
    const ids: string[] = []

    try {
      for (const address of ADDRESSES) {
        const request = new Request('https://functions.example.test/demo-preview', {
          method: 'POST',
          headers: { 'X-Forwarded-For': `203.0.113.9, ${address}` },
        })
        expect(readClientIp(request, { trustTestIp: false })).toBe(address)
        const normalized = normalizeIp(address)
        if (!normalized) throw new Error(`${address} is not an address`)
        const hmac = await clientIpHmac(request, { trustTestIp: false }, SECRET)
        expect(hmac).toBe(await ipHmac(normalized, SECRET))

        // As the function will: the service role reserves and finishes.
        const reserved = await actors.admin.rpc('reserve_demo_attempt', {
          ip_hmac: hmac,
          daily_cap: NO_CAP,
        })
        expect(reserved.error).toBeNull()
        const id = reserved.data as string
        ids.push(id)
        const finished = await actors.admin.rpc('finish_demo_attempt', {
          attempt: id,
          succeeded: true,
        })
        expect(finished.data).toBe(true)
      }

      const table = await db.query<{ row: string }>(
        'select to_jsonb(a)::text as row from public.demo_attempts a where id = any($1)',
        [ids],
      )
      const files = await db.query<{ name: string }>(
        `select name from storage.objects where bucket_id = 'demo'`,
      )
      const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)))
      const texts = [
        ...table.rows.map(({ row }) => row),
        ...files.rows.map(({ name }) => name),
        ...logged,
      ]

      expect(table.rows).toHaveLength(ADDRESSES.length)
      for (const address of ['203.0.113.9', ...ADDRESSES, '2001:db8:44:2', '2001:0db8:0044:0002']) {
        expect(texts.filter((text) => text.includes(address))).toEqual([])
      }
    } finally {
      spies.forEach((spy) => spy.mockRestore())
      await db.query('delete from public.demo_attempts where id = any($1)', [ids])
    }
  })
})

describe('isolation', () => {
  const clients = () =>
    [
      ['the visitor', actors.anonymous],
      ['a signed-in user', actors.userA.client],
    ] as const

  test('clients cannot select, insert, update or delete an attempt', async () => {
    const ip = newIp()
    const id = await reserveId(ip)

    try {
      for (const [, client] of clients()) {
        const answers = [
          await client.from('demo_attempts').select(),
          await client.from('demo_attempts').insert({ ip_hmac: newIp() }),
          await client.from('demo_attempts').update({ status: 'failed' }).eq('id', id),
          await client.from('demo_attempts').delete().eq('id', id),
        ]
        expect(answers.map(({ error }) => error?.code)).toEqual([
          '42501',
          '42501',
          '42501',
          '42501',
        ])
      }
      const { rows } = await db.query(
        'select status from public.demo_attempts where ip_hmac = $1',
        [ip],
      )
      expect(rows).toEqual([{ status: 'processing' }])
    } finally {
      await db.query('delete from public.demo_attempts where ip_hmac = $1', [ip])
    }
  })

  test.each([
    'public.reserve_demo_attempt(text, integer)',
    'public.finish_demo_attempt(uuid, boolean)',
    'public.purge_demo_attempts()',
    'public.demo_files_to_delete(interval)',
  ])('only the service role executes %s', async (signature) => {
    const { rows } = await db.query<Record<string, boolean>>(
      `select
      has_function_privilege('public', $1::regprocedure, 'execute') as public,
      has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
      has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
      has_function_privilege('service_role', $1::regprocedure, 'execute') as service_role`,
      [signature],
    )
    expect(rows).toEqual([{ public: false, anon: false, authenticated: false, service_role: true }])
  })

  test('clients cannot call the functions through the API', async () => {
    for (const [, client] of clients()) {
      const answers = [
        await client.rpc('reserve_demo_attempt', { ip_hmac: newIp(), daily_cap: NO_CAP }),
        await client.rpc('finish_demo_attempt', { attempt: crypto.randomUUID(), succeeded: true }),
        await client.rpc('purge_demo_attempts'),
        await client.rpc('demo_files_to_delete', { max_age: '0 seconds' }),
      ]
      expect(answers.map(({ error }) => error?.code)).toEqual(['42501', '42501', '42501', '42501'])
    }
  })

  test('the demo bucket is private, takes JPEG up to 1 MiB and has no policy', async () => {
    const bucket = await db.query(
      `select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'demo'`,
    )
    const policies = await db.query(
      `select policyname from pg_policies
      where schemaname = 'storage' and (qual like '%''demo''%' or with_check like '%''demo''%')`,
    )

    expect(bucket.rows).toEqual([
      { public: false, file_size_limit: '1048576', allowed_mime_types: ['image/jpeg'] },
    ])
    expect(policies.rows).toEqual([])
  })

  test('clients cannot list, read or write the demo files', async () => {
    const name = `${crypto.randomUUID()}.jpg`
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    const stored = await actors.admin.storage
      .from('demo')
      .upload(name, bytes, { contentType: 'image/jpeg' })
    expect(stored.error).toBeNull()

    try {
      for (const [, client] of clients()) {
        const bucket = client.storage.from('demo')
        const listed = await bucket.list()
        const read = await bucket.download(name)
        const signed = await bucket.createSignedUrl(name, 60)
        const written = await bucket.upload(`${crypto.randomUUID()}.jpg`, bytes, {
          contentType: 'image/jpeg',
        })
        const replaced = await bucket.update(name, bytes, { contentType: 'image/jpeg' })
        await bucket.remove([name])

        expect(listed.data ?? []).toEqual([])
        expect([read, signed, written, replaced].map(({ data }) => data)).toEqual([
          null,
          null,
          null,
          null,
        ])
      }
      const { rows } = await db.query(
        `select name from storage.objects where bucket_id = 'demo' and name = $1`,
        [name],
      )
      expect(rows).toEqual([{ name }])
    } finally {
      await actors.admin.storage.from('demo').remove([name])
    }
  })

  test('the guard finds no unsafe object', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})
