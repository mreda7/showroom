import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import ts from 'typescript'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { ipHmac, normalizeIp } from '../../supabase/functions/demo-preview/client-ip.ts'
import {
  type DemoStore,
  type Generate,
  handleDemo,
} from '../../supabase/functions/demo-preview/demo.ts'
import { createDemoStore } from '../../supabase/functions/demo-preview/store.ts'
import { MAX_BYTES } from '../../supabase/functions/_shared/image.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const FUNCTION = 'demo-preview'
const BUCKET = 'demo'

/** The handler tests use their own local-only secret, not the one of `supabase/config.jsonc`. */
const HANDLER_SECRET = 'local-only-demo-preview-handler-test-secret' // gitleaks:allow

/** The environment of the local stack, for the handler. */
const LOCAL_ENV: Record<string, string> = {
  DEMO_IP_SECRET: HANDLER_SECRET,
  DEMO_DAILY_CAP: '100000',
  DEMO_TRUST_TEST_IP: 'true',
  IMAGE_PROVIDER: 'simulated',
  VISION_PROVIDER: 'simulated',
  SUPABASE_URL: 'http://kong:8000',
}

let db: Client
let actors: TestActors
let localSecret: string

/** The local-only secret of `supabase/config.jsonc`, read by the local function. */
function readLocalSecret(): string {
  const path = fileURLToPath(new URL('../../supabase/config.jsonc', import.meta.url))
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { edge_runtime?: { secrets?: Record<string, string> } }
  }
  const secret = config?.edge_runtime?.secrets?.DEMO_IP_SECRET
  if (!secret) throw new Error('supabase/config.jsonc has no local DEMO_IP_SECRET')
  return secret
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  localSecret = readLocalSecret()
})

/** Every attempt that a test may have created, removed at the end with its file. */
const usedHmacs: string[] = []

afterAll(async () => {
  const { rows } = await db.query<{ id: string }>(
    'delete from public.demo_attempts where ip_hmac = any($1) returning id',
    [usedHmacs],
  )
  const names = rows.map(({ id }) => `${id}.jpg`)
  if (names.length > 0) await actors.admin.storage.from(BUCKET).remove(names)
  await actors.cleanup()
  await db.end()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A new IPv6 address in the documentation range, in its own /64: one new visitor per call. */
function newIp(): string {
  const [a = 0, b = 0] = crypto.getRandomValues(new Uint16Array(2))
  return `2001:db8:${a.toString(16)}:${b.toString(16)}::1`
}

/** The HMAC under which an attempt of this address is stored. */
async function hmacOf(ip: string, secret: string): Promise<string> {
  const normalized = normalizeIp(ip)
  if (!normalized) throw new Error('not an address')
  const hmac = await ipHmac(normalized, secret)
  usedHmacs.push(hmac)
  return hmac
}

interface Attempt {
  id: string
  status: string
}

async function attemptsOf(hmac: string): Promise<Attempt[]> {
  const { rows } = await db.query<Attempt>(
    'select id, status from public.demo_attempts where ip_hmac = $1 order by created_at',
    [hmac],
  )
  return rows
}

async function countAttempts(): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'select count(*)::int as n from public.demo_attempts',
  )
  return rows[0]?.n ?? 0
}

async function demoObjects(ids: string[]): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `select name from storage.objects where bucket_id = $1 and name = any($2)`,
    [BUCKET, ids.map((id) => `${id}.jpg`)],
  )
  return rows.map(({ name }) => name)
}

// Minimal images, built byte by byte.
const be16 = (value: number) => [value >> 8, value & 0xff]
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const segment = (marker: number, data: number[]) => [
  0xff,
  marker,
  ...be16(data.length + 2),
  ...data,
]

/** A baseline JPEG header with a frame of this size, optionally with EXIF. */
function jpeg({ width = 64, height = 48, exif = false } = {}): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(exif ? segment(0xe1, [...ascii('Exif'), 0, 0, 0x4d, 0x4d, 0, 0x2a]) : []),
    ...segment(0xc0, [8, ...be16(height), ...be16(width), 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ])
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

interface Answer {
  status: number
  body: unknown
}

/** A request to the local function, as the demo page sends it. */
async function invoke(
  client: SupabaseClient,
  bytes: Uint8Array,
  headers: Record<string, string>,
  method: 'POST' | 'GET' = 'POST',
): Promise<Answer> {
  const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
    method,
    headers,
    ...(method === 'POST' ? { body: new Blob([new Uint8Array(bytes)]) } : {}),
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

const demoHeaders = (ip: string, extra: Record<string, string> = {}) => ({
  'Content-Type': 'image/jpeg',
  'X-Demo-Decor': 'bright_studio',
  'X-Demo-Test-Ip': ip,
  ...extra,
})

describe('the local function', () => {
  test.each<[string, () => Uint8Array, Record<string, string>, number, string]>([
    [
      'a Content-Type other than image/jpeg',
      () => jpeg(),
      { 'Content-Type': 'image/png' },
      400,
      'invalid_input',
    ],
    ['an unknown decor', () => jpeg(), { 'X-Demo-Decor': 'beach' }, 400, 'invalid_input'],
    ['a body over MAX_BYTES', () => new Uint8Array(MAX_BYTES + 1), {}, 413, 'too_large'],
    ['a PNG sent as a JPEG', () => PNG, {}, 415, 'unsupported_type'],
    ['a side over 1024 px', () => jpeg({ width: 1025 }), {}, 422, 'invalid_image'],
    ['EXIF metadata', () => jpeg({ exif: true }), {}, 422, 'invalid_image'],
  ])('%s: refused, and no attempt is used', async (_, bytes, extra, status, error) => {
    const ip = newIp()

    const answer = await invoke(actors.anonymous, bytes(), demoHeaders(ip, extra))

    expect(answer).toEqual({ status, body: { error } })
    expect(await attemptsOf(await hmacOf(ip, localSecret))).toEqual([])
  })

  test('a missing decor: invalid_input, and no attempt is used', async () => {
    const ip = newIp()
    const headers: Record<string, string> = demoHeaders(ip)
    delete headers['X-Demo-Decor']

    const answer = await invoke(actors.anonymous, jpeg(), headers)

    expect(answer).toEqual({ status: 400, body: { error: 'invalid_input' } })
    expect(await attemptsOf(await hmacOf(ip, localSecret))).toEqual([])
  })

  test('a method other than POST: method_not_allowed', async () => {
    const answer = await invoke(actors.anonymous, jpeg(), demoHeaders(newIp()), 'GET')

    expect(answer).toEqual({ status: 405, body: { error: 'method_not_allowed' } })
  })

  test('without a client IP: demo_unavailable, and no attempt is created', async () => {
    const before = await countAttempts()
    const headers: Record<string, string> = demoHeaders('')
    delete headers['X-Demo-Test-Ip']

    const answer = await invoke(actors.anonymous, jpeg(), headers)

    expect(answer).toEqual({ status: 503, body: { error: 'demo_unavailable' } })
    expect(await countAttempts()).toBe(before)
  })

  // Until the generation exists, the function fails every attempt: failures never use the demo,
  // but an IP never makes more than 2 requests.
  test('two failed generations, then demo_limit; no file is left', async () => {
    const ip = newIp()

    const first = await invoke(actors.anonymous, jpeg(), demoHeaders(ip))
    // A signed-in user is a visitor like any other: the session is ignored.
    const second = await invoke(actors.userA.client, jpeg(), demoHeaders(ip))
    const third = await invoke(actors.anonymous, jpeg(), demoHeaders(ip))

    expect(first).toEqual({ status: 502, body: { error: 'generation_failed' } })
    expect(second).toEqual({ status: 502, body: { error: 'generation_failed' } })
    expect(third).toEqual({ status: 429, body: { error: 'demo_limit' } })
    const attempts = await attemptsOf(await hmacOf(ip, localSecret))
    expect(attempts.map(({ status }) => status)).toEqual(['failed', 'failed'])
    expect(await demoObjects(attempts.map(({ id }) => id))).toEqual([])
  })
})

describe('the handler, with a fake generation', () => {
  const PREVIEW = jpeg({ width: 32, height: 24 })

  /** The real store of the function, on the local stack. */
  const realStore = (): DemoStore => createDemoStore(actors.admin)

  function request(
    ip: string,
    extra: Record<string, string> = {},
    { method = 'POST', body = jpeg() }: { method?: string; body?: Uint8Array | null } = {},
  ): Request {
    return new Request('https://functions.example.test/demo-preview', {
      method,
      headers: demoHeaders(ip, extra),
      ...(body && method === 'POST' ? { body: new Uint8Array(body) } : {}),
    })
  }

  function run(
    req: Request,
    {
      store = realStore(),
      generate = vi.fn<Generate>(async () => PREVIEW),
      env = LOCAL_ENV,
    }: { store?: DemoStore; generate?: Generate; env?: Record<string, string | undefined> } = {},
  ) {
    return handleDemo(req, { store, generate, get: (name) => env[name] })
  }

  async function body(response: Response): Promise<unknown> {
    return response.json()
  }

  test('success: the preview, then demo_used from the same IP', async () => {
    const ip = newIp()
    const generate = vi.fn<Generate>(async () => PREVIEW)

    const response = await run(request(ip), { generate })

    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const answer = (await body(response)) as { previewUrl: string }
    expect(Object.keys(answer)).toEqual(['previewUrl'])
    const download = await fetch(answer.previewUrl)
    expect(download.status).toBe(200)
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(PREVIEW)

    expect(generate).toHaveBeenCalledOnce()
    const input = generate.mock.calls[0]?.[0]
    expect(input?.decor).toBe('bright_studio')
    expect(input?.photo).toEqual(jpeg())
    expect(input?.simulate).toBeNull()
    expect(input?.signal).toBeInstanceOf(AbortSignal)

    const hmac = await hmacOf(ip, HANDLER_SECRET)
    const attempts = await attemptsOf(hmac)
    expect(attempts.map(({ status }) => status)).toEqual(['succeeded'])
    expect(await demoObjects(attempts.map(({ id }) => id))).toEqual([`${attempts[0]?.id}.jpg`])

    const again = await run(request(ip))
    expect(again.status).toBe(429)
    expect(await body(again)).toEqual({ error: 'demo_used' })
  })

  test('a failure, then a success', async () => {
    const ip = newIp()

    const failed = await run(request(ip), {
      generate: async () => {
        throw new Error('provider_failure')
      },
    })
    const succeeded = await run(request(ip))

    expect(failed.status).toBe(502)
    expect(await body(failed)).toEqual({ error: 'generation_failed' })
    expect(succeeded.status).toBe(200)
    const attempts = await attemptsOf(await hmacOf(ip, HANDLER_SECRET))
    expect(attempts.map(({ status }) => status)).toEqual(['failed', 'succeeded'])
    expect(await demoObjects(attempts.slice(0, 1).map(({ id }) => id))).toEqual([])
  })

  test('the upload fails: generation_failed, the attempt failed, and no file', async () => {
    const ip = newIp()
    const store = realStore()
    store.upload = async () => {
      throw new Error('storage down')
    }

    const response = await run(request(ip), { store })

    expect(response.status).toBe(502)
    expect(await body(response)).toEqual({ error: 'generation_failed' })
    const attempts = await attemptsOf(await hmacOf(ip, HANDLER_SECRET))
    expect(attempts.map(({ status }) => status)).toEqual(['failed'])
    expect(await demoObjects(attempts.map(({ id }) => id))).toEqual([])
  })

  test('the third request of an IP: demo_limit, without a generation', async () => {
    const ip = newIp()
    const failing: Generate = async () => {
      throw new Error('timeout')
    }
    await run(request(ip), { generate: failing })
    await run(request(ip), { generate: failing })
    const generate = vi.fn<Generate>(async () => PREVIEW)

    const third = await run(request(ip), { generate })

    expect(third.status).toBe(429)
    expect(await body(third)).toEqual({ error: 'demo_limit' })
    expect(generate).not.toHaveBeenCalled()
  })

  test('two parallel requests: one is served, the other demo_in_progress', async () => {
    const ip = newIp()
    let release = () => {}
    let started = () => {}
    const running = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    const generate = vi.fn<Generate>(async () => {
      started()
      await gate
      return PREVIEW
    })

    const first = run(request(ip), { generate })
    await running
    const second = await run(request(ip), { generate })
    release()

    expect(second.status).toBe(409)
    expect(await body(second)).toEqual({ error: 'demo_in_progress' })
    expect((await first).status).toBe(200)
    expect(generate).toHaveBeenCalledOnce()
  })

  test('a daily cap of 0 turns the demo off: daily_cap_reached', async () => {
    const ip = newIp()
    const generate = vi.fn<Generate>(async () => PREVIEW)

    const response = await run(request(ip), {
      generate,
      env: { ...LOCAL_ENV, DEMO_DAILY_CAP: '0' },
    })

    expect(response.status).toBe(503)
    expect(await body(response)).toEqual({ error: 'daily_cap_reached' })
    expect(generate).not.toHaveBeenCalled()
    expect(await attemptsOf(await hmacOf(ip, HANDLER_SECRET))).toEqual([])
  })

  describe('not configured: demo_unavailable before the body is read, without reservation', () => {
    test.each<[string, Record<string, string | undefined>]>([
      ['no IP secret', { DEMO_IP_SECRET: undefined }],
      ['an IP secret of 31 characters', { DEMO_IP_SECRET: 'a'.repeat(31) }],
      ['no daily cap', { DEMO_DAILY_CAP: undefined }],
      ['a daily cap that is not a number', { DEMO_DAILY_CAP: 'many' }],
      ['a negative daily cap', { DEMO_DAILY_CAP: '-1' }],
      ['a daily cap that is not an integer', { DEMO_DAILY_CAP: '1.5' }],
      ['Photoroom without its key', { IMAGE_PROVIDER: undefined }],
      ['OpenAI without its key', { VISION_PROVIDER: undefined }],
    ])('%s', async (_, change) => {
      const store: DemoStore = {
        reserve: vi.fn(async () => crypto.randomUUID()),
        finish: vi.fn(async () => true),
        upload: vi.fn(async () => {}),
        sign: vi.fn(async () => 'https://storage.example.test/signed'),
      }
      const generate = vi.fn<Generate>(async () => PREVIEW)
      // The platform header too: without the simulated provider, the test header is not trusted.
      const req = request(newIp(), { 'X-Forwarded-For': newIp() })

      const response = await run(req, { store, generate, env: { ...LOCAL_ENV, ...change } })

      expect(response.status).toBe(503)
      expect(await body(response)).toEqual({ error: 'demo_unavailable' })
      expect(req.bodyUsed).toBe(false)
      expect(store.reserve).not.toHaveBeenCalled()
      expect(generate).not.toHaveBeenCalled()
    })

    test('a missing client IP', async () => {
      const store = realStore()
      const reserve = vi.spyOn(store, 'reserve')
      const req = new Request('https://functions.example.test/demo-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg', 'X-Demo-Decor': 'bright_studio' },
        body: new Uint8Array(jpeg()),
      })

      const response = await run(req, { store })

      expect(response.status).toBe(503)
      expect(await body(response)).toEqual({ error: 'demo_unavailable' })
      expect(req.bodyUsed).toBe(false)
      expect(reserve).not.toHaveBeenCalled()
    })
  })

  test('with real providers, X-Demo-Test-Ip and X-Demo-Simulate are ignored', async () => {
    const testIp = newIp()
    const platformIp = newIp()
    const generate = vi.fn<Generate>(async () => PREVIEW)
    const env = {
      ...LOCAL_ENV,
      IMAGE_PROVIDER: undefined,
      PHOTOROOM_API_KEY: 'test-key', // gitleaks:allow
    }

    const response = await run(
      request(testIp, { 'X-Forwarded-For': platformIp, 'X-Demo-Simulate': 'photo-fail' }),
      { generate, env },
    )

    expect(response.status).toBe(200)
    expect(generate.mock.calls[0]?.[0].simulate).toBeNull()
    expect(await attemptsOf(await hmacOf(testIp, HANDLER_SECRET))).toEqual([])
    expect(await attemptsOf(await hmacOf(platformIp, HANDLER_SECRET))).toHaveLength(1)
  })

  test('on a hosted project, X-Demo-Test-Ip is ignored even when trusted', async () => {
    const testIp = newIp()
    const platformIp = newIp()
    const env = { ...LOCAL_ENV, SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co' }

    const response = await run(request(testIp, { 'X-Forwarded-For': platformIp }), { env })

    expect(response.status).toBe(200)
    expect(await attemptsOf(await hmacOf(testIp, HANDLER_SECRET))).toEqual([])
    expect(await attemptsOf(await hmacOf(platformIp, HANDLER_SECRET))).toHaveLength(1)
  })

  test('with simulated providers, X-Demo-Simulate is passed to the generation', async () => {
    const generate = vi.fn<Generate>(async () => {
      throw new Error('simulated')
    })

    const response = await run(request(newIp(), { 'X-Demo-Simulate': 'plate-unmasked' }), {
      generate,
    })

    expect(response.status).toBe(502)
    expect(generate.mock.calls[0]?.[0].simulate).toBe('plate-unmasked')
  })

  test('a session is ignored', async () => {
    const response = await run(request(newIp(), { Authorization: 'Bearer not-a-token' }))

    expect(response.status).toBe(200)
  })

  test('OPTIONS: 204 with CORS', async () => {
    const response = await run(request(newIp(), {}, { method: 'OPTIONS', body: null }))

    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS')
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe(
      'authorization, apikey, content-type, x-client-info, x-demo-decor, x-demo-simulate, x-demo-test-ip',
    )
  })

  test('an error of the store: unexpected', async () => {
    const store = realStore()
    store.reserve = async () => {
      throw new Error('database down')
    }

    const response = await run(request(newIp()), { store })

    expect(response.status).toBe(500)
    expect(await body(response)).toEqual({ error: 'unexpected' })
  })

  test('the logs hold no IP, HMAC, path or URL', async () => {
    const lines: string[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '))
      })
    }
    const ip = newIp()

    const failed = await run(request(ip), {
      generate: async () => {
        throw new Error(`provider body that echoes ${ip}`)
      },
    })
    const succeeded = await run(request(ip))
    const used = await run(request(ip))
    const { previewUrl } = (await succeeded.json()) as { previewUrl: string }

    expect([failed.status, succeeded.status, used.status]).toEqual([502, 200, 429])
    const hmac = await hmacOf(ip, HANDLER_SECRET)
    const ids = (await attemptsOf(hmac)).map(({ id }) => id)
    const logs = lines.join('\n')
    for (const secret of [ip, hmac, previewUrl, new URL(previewUrl).pathname, ...ids]) {
      expect(logs).not.toContain(secret)
    }
    expect(lines.map((line) => Object.keys(JSON.parse(line) as object).sort())).toEqual([
      ['error', 'status'],
      ['duration', 'status'],
      ['error', 'status'],
    ])
  })
})
