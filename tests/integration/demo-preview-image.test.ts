import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import { Image } from 'imagescript'
import type { Client } from 'pg'
import ts from 'typescript'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { readImageHeader } from '../../supabase/functions/_shared/image.ts'
import { ipHmac, normalizeIp } from '../../supabase/functions/demo-preview/client-ip.ts'
import { handleDemo } from '../../supabase/functions/demo-preview/demo.ts'
import { createDemoGenerator } from '../../supabase/functions/demo-preview/preview.ts'
import { createDemoStore } from '../../supabase/functions/demo-preview/store.ts'
import { decorParameters } from '../../supabase/functions/vehicle-pack-task/image/decors.ts'
import { PHOTOROOM_ENDPOINT } from '../../supabase/functions/vehicle-pack-task/image/photoroom.ts'
import { plateRect, type Rect } from '../../supabase/functions/vehicle-pack-task/plate/overlay.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const FUNCTION = 'demo-preview'
const BUCKET = 'demo'
/** The plate of the simulated detector: bottom center, 30% by 8%. */
const SIMULATED_PLATE = { x: 0.35, y: 0.86, width: 0.3, height: 0.08 }
/** A color that neither the plate (white, dark ink) nor the watermark (white) has. */
const RED = 0xc02020ff
const SIDE = 1024
const HEIGHT = 768

/** The handler tests use their own local-only secret, not the one of `supabase/config.jsonc`. */
const HANDLER_SECRET = 'local-only-demo-preview-image-test-secret' // gitleaks:allow

const LOCAL_ENV: Record<string, string | undefined> = {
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
let source: Uint8Array

function readLocalSecret(): string {
  const path = fileURLToPath(new URL('../../supabase/config.jsonc', import.meta.url))
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { edge_runtime?: { secrets?: Record<string, string> } }
  }
  const secret = config?.edge_runtime?.secrets?.DEMO_IP_SECRET
  if (!secret) throw new Error('supabase/config.jsonc has no local DEMO_IP_SECRET')
  return secret
}

const usedHmacs: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  localSecret = readLocalSecret()
  // A valid demo photo: 1024 px, no metadata, as the demo page sends it.
  source = await new Image(SIDE, HEIGHT)
    .fill(RED)
    .encodeJPEG({ quality: 90, metadata: { software: null } })
})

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
  vi.unstubAllGlobals()
})

function newIp(): string {
  const [a = 0, b = 0] = crypto.getRandomValues(new Uint16Array(2))
  return `2001:db8:${a.toString(16)}:${b.toString(16)}::1`
}

async function hmacOf(ip: string, secret: string): Promise<string> {
  const normalized = normalizeIp(ip)
  if (!normalized) throw new Error('not an address')
  const hmac = await ipHmac(normalized, secret)
  usedHmacs.push(hmac)
  return hmac
}

async function attemptsOf(hmac: string): Promise<{ id: string; status: string }[]> {
  const { rows } = await db.query<{ id: string; status: string }>(
    'select id, status from public.demo_attempts where ip_hmac = $1 order by created_at',
    [hmac],
  )
  return rows
}

/** Every object of every bucket, as `bucket/name`. */
async function allObjects(): Promise<Set<string>> {
  const { rows } = await db.query<{ path: string }>(
    `select bucket_id || '/' || name as path from storage.objects`,
  )
  return new Set(rows.map(({ path }) => path))
}

/** The objects written since the snapshot `before`. */
async function objectsSince(before: Set<string>): Promise<string[]> {
  return [...(await allObjects())].filter((path) => !before.has(path))
}

async function demoObjects(ids: string[]): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    'select name from storage.objects where bucket_id = $1 and name = any($2)',
    [BUCKET, ids.map((id) => `${id}.jpg`)],
  )
  return rows.map(({ name }) => name)
}

const demoHeaders = (ip: string, extra: Record<string, string> = {}) => ({
  'Content-Type': 'image/jpeg',
  'X-Demo-Decor': 'bright_studio',
  'X-Demo-Test-Ip': ip,
  ...extra,
})

/** A request to the local function, with the generation of `index.ts`. */
async function invoke(
  client: SupabaseClient,
  ip: string,
  extra: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
    method: 'POST',
    headers: demoHeaders(ip, extra),
    body: new Blob([new Uint8Array(source)]),
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

/**
 * The signed URL names the API as the function sees it (`http://kong:8000` on the local stack): the
 * same path, through the API URL of the tests.
 */
async function download(url: string): Promise<Uint8Array> {
  const { pathname, search } = new URL(url)
  const response = await fetch(`${inject('stack').apiUrl}${pathname}${search}`)
  expect(response.status).toBe(200)
  return new Uint8Array(await response.arrayBuffer())
}

type Rgb = [number, number, number]

function pixel(image: Image, x: number, y: number): Rgb {
  const offset = (y * image.width + x) * 4
  const { bitmap } = image
  return [bitmap[offset] ?? 0, bitmap[offset + 1] ?? 0, bitmap[offset + 2] ?? 0]
}

const isSource = ([r, g, b]: Rgb) => r > 140 && g < 70 && b < 70
const isWhite = ([r, g, b]: Rgb) => r > 200 && g > 200 && b > 200

/**
 * The share of pixels of rows [from, to) that differ from the photo without the watermark (plain red),
 * outside the columns of the plate.
 */
function changedShare(image: Image, from: number, to: number): number {
  let changed = 0
  let total = 0
  for (let y = Math.floor(from); y < Math.ceil(to); y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (x > image.width * 0.3 && x < image.width * 0.7) continue
      if (!isSource(pixel(image, x, y))) changed += 1
      total += 1
    }
  }
  return changed / total
}

/** The pixels of the middle half of a rectangle. */
function middleOf(image: Image, rect: Rect): Rgb[] {
  const pixels: Rgb[] = []
  const { left, top, width, height } = rect
  for (let y = top + Math.floor(height / 4); y < top + Math.ceil((3 * height) / 4); y += 1) {
    for (let x = left + Math.floor(width / 4); x < left + Math.ceil((3 * width) / 4); x += 1) {
      pixels.push(pixel(image, x, y))
    }
  }
  return pixels
}

describe('the local function, with the simulated providers', () => {
  test('a valid photo: one watermarked preview, reduced, without metadata, and only its URL', async () => {
    const ip = newIp()
    const since = await allObjects()

    const answer = await invoke(actors.anonymous, ip)

    expect(answer.status).toBe(200)
    expect(Object.keys(answer.body as object)).toEqual(['previewUrl'])
    const attempts = await attemptsOf(await hmacOf(ip, localSecret))
    expect(attempts.map(({ status }) => status)).toEqual(['succeeded'])
    expect(await objectsSince(since)).toEqual([`${BUCKET}/${attempts[0]?.id}.jpg`])

    const bytes = await download((answer.body as { previewUrl: string }).previewUrl)
    const header = readImageHeader(bytes, 'image/jpeg')
    expect(header).toEqual({ width: 800, height: 600, metadata: false })
    const image = await Image.decode(bytes)
    expect(changedShare(image, 0, 60)).toBeGreaterThan(0.01)
    expect(changedShare(image, 270, 330)).toBeGreaterThan(0.01)
    expect(changedShare(image, 540, 600)).toBeGreaterThan(0.01)
  })

  test('the plate is masked with the white ShowroomFlash plate, not the source pixels', async () => {
    const answer = await invoke(actors.anonymous, newIp())

    expect(answer.status).toBe(200)
    const bytes = await download((answer.body as { previewUrl: string }).previewUrl)
    const image = await Image.decode(bytes)
    const plate = plateRect(SIMULATED_PLATE, image.width, image.height) as Rect
    const pixels = middleOf(image, plate)
    expect(pixels.filter(isWhite).length).toBeGreaterThan(pixels.length * 0.3)
    expect(pixels.filter(isSource).length).toBeLessThan(pixels.length * 0.02)
  })

  test.each(['photo-fail', 'plate-unmasked'])(
    '%s: generation_failed, no file, and the next request is accepted',
    async (simulate) => {
      const ip = newIp()

      const failed = await invoke(actors.anonymous, ip, { 'X-Demo-Simulate': simulate })
      const attempts = await attemptsOf(await hmacOf(ip, localSecret))
      const next = await invoke(actors.anonymous, ip)

      expect(failed).toEqual({ status: 502, body: { error: 'generation_failed' } })
      expect(attempts.map(({ status }) => status)).toEqual(['failed'])
      expect(await demoObjects(attempts.map(({ id }) => id))).toEqual([])
      expect(next.status).toBe(200)
    },
  )

  test('no-plate: the preview, with nothing to mask', async () => {
    const answer = await invoke(actors.anonymous, newIp(), { 'X-Demo-Simulate': 'no-plate' })

    expect(answer.status).toBe(200)
    const image = await Image.decode(
      await download((answer.body as { previewUrl: string }).previewUrl),
    )
    const plate = plateRect(SIMULATED_PLATE, image.width, image.height) as Rect
    const pixels = middleOf(image, plate)
    expect(pixels.filter(isWhite).length).toBeLessThan(pixels.length * 0.3)
  })

  test('clients cannot list or download a demo object', async () => {
    const ip = newIp()
    const answer = await invoke(actors.anonymous, ip)
    expect(answer.status).toBe(200)
    const [attempt] = await attemptsOf(await hmacOf(ip, localSecret))
    const name = `${attempt?.id}.jpg`

    for (const client of [actors.anonymous, actors.userA.client]) {
      const listed = await client.storage.from(BUCKET).list()
      expect(listed.data ?? []).toEqual([])
      const downloaded = await client.storage.from(BUCKET).download(name)
      expect(downloaded.data).toBeNull()
      expect(downloaded.error).not.toBeNull()
    }
  })
})

describe('the handler with the real generation', () => {
  const run = (req: Request, env: Record<string, string | undefined> = LOCAL_ENV) => {
    const get = (name: string) => env[name]
    return handleDemo(req, {
      store: createDemoStore(actors.admin),
      generate: createDemoGenerator(get),
      get,
    })
  }

  const request = (ip: string, extra: Record<string, string> = {}) =>
    new Request('https://functions.example.test/demo-preview', {
      method: 'POST',
      headers: demoHeaders(ip, extra),
      body: new Uint8Array(source),
    })

  function captureLogs(): string[] {
    const lines: string[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '))
      })
    }
    return lines
  }

  test('no answer or log holds the clean image or a path of it', async () => {
    const lines = captureLogs()
    const since = await allObjects()
    const ip = newIp()

    const succeeded = await run(request(ip))
    const failed = await run(request(newIp(), { 'X-Demo-Simulate': 'plate-unmasked' }))

    expect(succeeded.status).toBe(200)
    const body = (await succeeded.json()) as { previewUrl: string }
    expect(Object.keys(body)).toEqual(['previewUrl'])
    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({ error: 'generation_failed' })
    // Only the watermarked file was stored: no original, no Photoroom output.
    const [attempt] = await attemptsOf(await hmacOf(ip, HANDLER_SECRET))
    expect(await objectsSince(since)).toEqual([`${BUCKET}/${attempt?.id}.jpg`])
    expect(lines.map((line) => Object.keys(JSON.parse(line) as object).sort())).toEqual([
      ['duration', 'status'],
      ['error', 'status'],
    ])
  })

  describe('with the hosted providers, OpenAI and Photoroom replaced', () => {
    const HOSTED: Record<string, string | undefined> = {
      ...LOCAL_ENV,
      IMAGE_PROVIDER: undefined,
      VISION_PROVIDER: undefined,
      PHOTOROOM_API_KEY: 'sk_pr_test', // gitleaks:allow
      OPENAI_API_KEY: 'sk-test', // gitleaks:allow
    }

    const openAi = (output: unknown) =>
      Response.json({
        output: [
          { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] },
        ],
        usage: { input_tokens: 100, output_tokens: 10 },
      })

    interface PhotoroomCall {
      fields: Record<string, string>
      headers: Record<string, string>
    }

    /** OpenAI answers in order; Photoroom answers with `photoroom`, or echoes the photo. */
    function fakeProviders(
      answers: (() => Response)[],
      photoroom?: () => Response,
    ): { photoroom: PhotoroomCall[]; openAi: string[] } {
      const calls = { photoroom: [] as PhotoroomCall[], openAi: [] as string[] }
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url === PHOTOROOM_ENDPOINT) {
          const form = init?.body as FormData
          const fields: Record<string, string> = {}
          let image: Uint8Array | null = null
          for (const [name, value] of form.entries()) {
            if (typeof value === 'string') fields[name] = value
            else image = new Uint8Array(await value.arrayBuffer())
          }
          calls.photoroom.push({
            fields,
            headers: Object.fromEntries(new Headers(init?.headers).entries()),
          })
          if (photoroom) return photoroom()
          return new Response(image, { headers: { 'Content-Type': 'image/jpeg' } })
        }
        if (url.startsWith('https://api.openai.com/')) {
          calls.openAi.push(String(init?.body))
          const answer = answers.shift()
          if (!answer) throw new Error('no answer')
          return answer()
        }
        // The local stack: the database and the storage.
        return realFetch(input, init)
      })
      return calls
    }

    test('one Photoroom call with the decor parameters only: no name, logo or IP', async () => {
      const ip = newIp()
      const calls = fakeProviders([
        () => openAi({ plates: [SIMULATED_PLATE] }),
        () => openAi({ readable_plate: false }),
      ])

      const response = await run(request(newIp(), { 'X-Forwarded-For': ip }), HOSTED)

      expect(response.status).toBe(200)
      expect(calls.photoroom).toHaveLength(1)
      expect(calls.photoroom[0]?.fields).toEqual(decorParameters('bright_studio'))
      const sent = JSON.stringify(calls.photoroom[0]) + calls.openAi.join('')
      expect(sent).not.toContain('ShowroomFlash')
      expect(sent).not.toContain(ip)
      expect(calls.openAi).toHaveLength(2)
    })

    test('a Photoroom failure: generation_failed after one call, and no file', async () => {
      const ip = newIp()
      const calls = fakeProviders(
        [() => openAi({ plates: [SIMULATED_PLATE] })],
        () => new Response('busy', { status: 500 }),
      )

      const response = await run(request(newIp(), { 'X-Forwarded-For': ip }), HOSTED)

      expect(response.status).toBe(502)
      expect(await response.json()).toEqual({ error: 'generation_failed' })
      expect(calls.photoroom).toHaveLength(1)
      const attempts = await attemptsOf(await hmacOf(ip, HANDLER_SECRET))
      expect(attempts.map(({ status }) => status)).toEqual(['failed'])
      expect(await demoObjects(attempts.map(({ id }) => id))).toEqual([])
    })

    test('a detector error fails closed, before Photoroom', async () => {
      const calls = fakeProviders([() => new Response('busy', { status: 500 })])

      const response = await run(request(newIp(), { 'X-Forwarded-For': newIp() }), HOSTED)

      expect(response.status).toBe(502)
      expect(calls.photoroom).toHaveLength(0)
    })

    test('a readable plate on the result fails closed', async () => {
      fakeProviders([
        () => openAi({ plates: [SIMULATED_PLATE] }),
        () => openAi({ readable_plate: true }),
      ])

      const response = await run(request(newIp(), { 'X-Forwarded-For': newIp() }), HOSTED)

      expect(response.status).toBe(502)
    })
  })

  test('without the vision provider, the generation refuses before any call', async () => {
    const fetchSpy = vi.fn(globalThis.fetch)
    vi.stubGlobal('fetch', fetchSpy)
    const generate = createDemoGenerator(
      (name) => ({ PHOTOROOM_API_KEY: 'sk_pr_test' })[name], // gitleaks:allow
    )

    await expect(
      generate({
        photo: source,
        decor: 'bright_studio',
        simulate: null,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
