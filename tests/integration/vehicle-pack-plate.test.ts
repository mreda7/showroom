import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Image } from 'imagescript'
import { Client } from 'pg'
import ts from 'typescript'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { chooseImageProcessor } from '../../supabase/functions/vehicle-pack-task/image-provider.ts'
import { PHOTOROOM_ENDPOINT } from '../../supabase/functions/vehicle-pack-task/image/photoroom.ts'
import { plateRect, type Rect } from '../../supabase/functions/vehicle-pack-task/plate/overlay.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const LOGOS = 'garage-logos'
const VAULT = ['vehicle_pack_worker_url', 'vehicle_pack_worker_secret'] as const
const LOCAL_WORKER_URL = 'http://api.supabase.internal:8000/functions/v1/vehicle-pack-task'
const PACK_TIMEOUT_MS = 40_000
const GARAGE = 'Garage du Test'
/** The plate of the simulated detector: bottom center, 30% by 8%. */
const SIMULATED_PLATE = { x: 0.35, y: 0.86, width: 0.3, height: 0.08 }
const WIDTH = 400
const HEIGHT = 300
const GRAY = 0x606060ff

const photo = () => new Image(WIDTH, HEIGHT).fill(GRAY).encodeJPEG({ quality: 90 })
const redLogo = () => new Image(100, 50).fill(0xff0000ff).encodePNG()

/** The pixels of the middle half of a rectangle, as [r, g, b]. */
async function pixelsIn(jpeg: Uint8Array, rect: Rect): Promise<[number, number, number][]> {
  const image = await Image.decode(jpeg)
  const pixels: [number, number, number][] = []
  const { left, top, width, height } = rect
  for (let y = top + Math.floor(height / 4); y < top + Math.ceil((3 * height) / 4); y += 1) {
    for (let x = left + Math.floor(width / 4); x < left + Math.ceil((3 * width) / 4); x += 1) {
      const offset = (y * image.width + x) * 4
      const { bitmap } = image
      pixels.push([bitmap[offset] ?? 0, bitmap[offset + 1] ?? 0, bitmap[offset + 2] ?? 0])
    }
  }
  return pixels
}

async function centerOf(jpeg: Uint8Array, rect: Rect): Promise<[number, number, number]> {
  const pixels = await pixelsIn(jpeg, {
    ...rect,
    left: rect.left + Math.floor(rect.width / 2) - 1,
    top: rect.top + Math.floor(rect.height / 2) - 1,
    width: 2,
    height: 2,
  })
  return pixels[0] ?? [0, 0, 0]
}

const isRed = ([r, g, b]: [number, number, number]) => r > 200 && g < 60 && b < 60
const isWhite = ([r, g, b]: [number, number, number]) => r > 200 && g > 200 && b > 200
const isDark = ([r, g, b]: [number, number, number]) => r < 100 && g < 100 && b < 100

/** White with dark letters: the garage name. */
async function expectName(jpeg: Uint8Array, rect: Rect) {
  const pixels = await pixelsIn(jpeg, rect)
  expect(pixels.filter(isWhite).length).toBeGreaterThan(pixels.length * 0.3)
  expect(pixels.filter(isDark).length).toBeGreaterThan(pixels.length * 0.02)
}

const plate = plateRect(SIMULATED_PLATE, WIDTH, HEIGHT) as Rect

describe('masking with the hosted providers, OpenAI and Photoroom replaced', () => {
  const KEYS: Record<string, string> = {
    PHOTOROOM_API_KEY: 'sk_pr_test',
    OPENAI_API_KEY: 'sk-test',
  }
  const hosted = (name: string) => KEYS[name]
  const context = { notes: null, position: 0 }

  const openAi = (output: unknown) =>
    Response.json({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] },
      ],
      usage: { input_tokens: 100, output_tokens: 10 },
    })

  interface Call {
    url: string
    /** The JSON of an OpenAI request, or the text fields of a Photoroom request. */
    text: string
    /** The photo sent to Photoroom. */
    image: Uint8Array | null
  }

  /** OpenAI answers in order; Photoroom returns the photo that it receives. */
  function fakeProviders(...answers: (() => Response)[]) {
    const calls: Call[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === PHOTOROOM_ENDPOINT) {
        const form = init?.body as FormData
        let image: Uint8Array | null = null
        const fields: string[] = []
        for (const [name, value] of form.entries()) {
          if (typeof value === 'string') fields.push(`${name}=${value}`)
          else image = new Uint8Array(await value.arrayBuffer())
        }
        calls.push({ url, text: fields.join('&'), image })
        return new Response(image, { headers: { 'Content-Type': 'image/jpeg' } })
      }
      calls.push({ url, text: String(init?.body), image: null })
      const answer = answers.shift()
      if (!answer) throw new Error('no answer')
      return answer()
    })
    return calls
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const process = async (garage: { name: string | null; logo?: Uint8Array | null }) =>
    chooseImageProcessor(hosted, context).process({
      image: await photo(),
      decor: 'bright_studio',
      maskPlate: true,
      garage,
      signal: AbortSignal.timeout(10_000),
    })

  test('detect, draw the logo, Photoroom, then check: Photoroom never receives the plate', async () => {
    const calls = fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => openAi({ readable_plate: false }),
    )

    const result = await process({ name: GARAGE, logo: await redLogo() })

    expect(calls.map(({ url }) => url === PHOTOROOM_ENDPOINT)).toEqual([false, true, false])
    const sent = calls[1]?.image ?? new Uint8Array()
    expect(isRed(await centerOf(sent, plate))).toBe(true)
    expect(isRed(await centerOf(result.image, plate))).toBe(true)
    expect(result.usage).toEqual({
      photoroom_calls: 1,
      openai_calls: 2,
      openai_input_tokens: 200,
      openai_output_tokens: 20,
    })
    // Neither the name nor the logo leaves: they are drawn in code.
    for (const { text } of calls) expect(text).not.toContain(GARAGE)
  })

  test('without a logo, the garage name is drawn', async () => {
    fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => openAi({ readable_plate: false }),
    )

    const result = await process({ name: GARAGE, logo: null })

    await expectName(result.image, plate)
  })

  test('a logo that cannot be decoded: the garage name is drawn', async () => {
    fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => openAi({ readable_plate: false }),
    )

    const result = await process({ name: GARAGE, logo: new Uint8Array([1, 2, 3, 4]) })

    await expectName(result.image, plate)
  })

  test('neither logo nor name: a blank plate', async () => {
    fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => openAi({ readable_plate: false }),
    )

    const result = await process({ name: null, logo: null })

    const pixels = await pixelsIn(result.image, plate)
    expect(pixels.every(isWhite)).toBe(true)
  })

  test('a readable plate on the final image fails the photo with plate_unmasked', async () => {
    fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => openAi({ readable_plate: true }),
    )

    await expect(process({ name: GARAGE })).rejects.toMatchObject({ code: 'plate_unmasked' })
  })

  test('a detector error fails the photo before Photoroom', async () => {
    const calls = fakeProviders(() => new Response('busy', { status: 500 }))

    await expect(process({ name: GARAGE })).rejects.toMatchObject({ code: 'provider_error' })
    expect(calls.map(({ url }) => url === PHOTOROOM_ENDPOINT)).toEqual([false])
  })

  test('a check error fails the photo', async () => {
    fakeProviders(
      () => openAi({ plates: [SIMULATED_PLATE] }),
      () => new Response('busy', { status: 500 }),
    )

    await expect(process({ name: GARAGE })).rejects.toMatchObject({ code: 'provider_error' })
  })

  test('masking off: no detection and no check, the original goes to Photoroom', async () => {
    const calls = fakeProviders()
    const original = await photo()

    const result = await chooseImageProcessor(hosted, context).process({
      image: original,
      decor: 'bright_studio',
      maskPlate: false,
      garage: { name: GARAGE },
      signal: AbortSignal.timeout(10_000),
    })

    expect(calls.map(({ url }) => url)).toEqual([PHOTOROOM_ENDPOINT])
    expect(calls[0]?.image).toEqual(original)
    expect(result.usage).toEqual({ photoroom_calls: 1 })
  })
})

describe('a pack with masking, on the local stack with simulated providers', () => {
  let db: Client
  let actors: TestActors
  let savedVault: { name: string; secret: string }[] = []
  let savedProfile: { garage_name: string | null; logo_path: string | null } | undefined

  function readLocalSecret(): string {
    const path = fileURLToPath(new URL('../../supabase/config.jsonc', import.meta.url))
    const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
      config?: { edge_runtime?: { secrets?: Record<string, string> } }
    }
    const secret = config?.edge_runtime?.secrets?.VEHICLE_PACK_TASK_SECRET
    if (!secret) throw new Error('supabase/config.jsonc has no local VEHICLE_PACK_TASK_SECRET')
    return secret
  }

  async function setVault(values: { url: string; secret: string } | null) {
    await db.query('delete from vault.secrets where name = any($1)', [VAULT])
    if (!values) return
    await db.query('select vault.create_secret($1, $2)', [values.url, VAULT[0]])
    await db.query('select vault.create_secret($1, $2)', [values.secret, VAULT[1]])
  }

  async function profile(garageName: string | null, logo: Uint8Array | null) {
    const userId = actors.userA.id
    let logoPath: string | null = null
    if (logo) {
      logoPath = `${userId}/logo`
      const { error } = await actors.admin.storage
        .from(LOGOS)
        .upload(logoPath, logo, { contentType: 'image/png', upsert: true })
      if (error) throw error
    }
    await db.query(
      'update public.garage_profiles set garage_name = $2, logo_path = $3 where user_id = $1',
      [userId, garageName, logoPath],
    )
  }

  /** Starts a pack of one photo with masking on, and waits until it ends. */
  async function pack(image: Uint8Array, notes: string | null, mask = true) {
    const userId = actors.userA.id
    const path = `${userId}/${crypto.randomUUID()}/${crypto.randomUUID()}`
    const { error } = await actors.admin.storage
      .from(RAW)
      .upload(path, image, { contentType: 'image/jpeg' })
    if (error) throw error
    const { rows } = await db.query<{ id: string }>(
      `select (public.start_vehicle_pack($1, gen_random_uuid(), 'Peugeot 308', $2, 'bright_studio',
        $3, $4)).id`,
      [userId, { year: 2019, mileage: 85000, price: 12900, notes }, mask, [path]],
    )
    const vehicleId = rows[0]?.id ?? ''
    await expect
      .poll(
        async () => {
          const { rows: state } = await db.query<{ status: string; running: boolean }>(
            `select v.status, exists (select 1 from public.vehicle_pack_tasks t
              where t.vehicle_id = v.id and t.status = 'running') as running
            from public.vehicles v where v.id = $1`,
            [vehicleId],
          )
          return state[0]?.status !== 'processing' && !state[0]?.running
        },
        { timeout: PACK_TIMEOUT_MS, interval: 250 },
      )
      .toBe(true)
    const { rows: done } = await db.query<{ status: string; generated_photos: string[] }>(
      'select status, generated_photos from public.vehicles where id = $1',
      [vehicleId],
    )
    const { rows: tasks } = await db.query<{ attempts: number }>(
      `select attempts from public.vehicle_pack_tasks where vehicle_id = $1 and kind = 'photo'`,
      [vehicleId],
    )
    const { rows: refunds } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.credit_ledger where vehicle_id = $1 and reason = 'refund'`,
      [vehicleId],
    )
    return {
      vehicleId,
      status: done[0]?.status,
      photos: done[0]?.generated_photos ?? [],
      attempts: tasks[0]?.attempts,
      refunds: refunds[0]?.n,
    }
  }

  async function output(path: string): Promise<Uint8Array> {
    const { data, error } = await actors.admin.storage.from(OUTPUTS).download(path)
    if (error) throw error
    return new Uint8Array(await data.arrayBuffer())
  }

  async function removeFiles(bucket: string) {
    const { rows } = await db.query<{ name: string }>(
      `select name from storage.objects where bucket_id = $1 and (storage.foldername(name))[1] = $2`,
      [bucket, actors.userA.id],
    )
    if (rows.length > 0) {
      await actors.admin.storage.from(bucket).remove(rows.map(({ name }) => name))
    }
  }

  beforeAll(async () => {
    db = await openDatabase()
    actors = await createTestActors()
    const { rows } = await db.query<{ name: string; secret: string }>(
      'select name, decrypted_secret as secret from vault.decrypted_secrets where name = any($1)',
      [VAULT],
    )
    savedVault = rows
    const { rows: profiles } = await db.query<{
      garage_name: string | null
      logo_path: string | null
    }>('select garage_name, logo_path from public.garage_profiles where user_id = $1', [
      actors.userA.id,
    ])
    savedProfile = profiles[0]
    await db.query(
      `insert into public.credit_ledger (user_id, amount, source, reason, reference)
      values ($1, 20, 'purchase', 'grant', 'purchase:' || gen_random_uuid())`,
      [actors.userA.id],
    )
    await setVault({ url: LOCAL_WORKER_URL, secret: readLocalSecret() })
  })

  afterAll(async () => {
    await setVault(null)
    for (const { name, secret } of savedVault) {
      await db.query('select vault.create_secret($1, $2)', [secret, name])
    }
    if (savedProfile) {
      await db.query(
        'update public.garage_profiles set garage_name = $2, logo_path = $3 where user_id = $1',
        [actors.userA.id, savedProfile.garage_name, savedProfile.logo_path],
      )
    }
    for (const bucket of [RAW, OUTPUTS, LOGOS]) await removeFiles(bucket)
    await actors.cleanup()
    await db.end()
  })

  test('with a logo: the plate shows the logo', async () => {
    await profile(GARAGE, await redLogo())

    const result = await pack(await photo(), null)

    expect(result.status).toBe('completed')
    const stored = await output(result.photos[0] ?? '')
    expect(isRed(await centerOf(stored, plate))).toBe(true)
  })

  test('without a logo: the plate shows the garage name', async () => {
    await profile(GARAGE, null)

    const result = await pack(await photo(), null)

    expect(result.status).toBe('completed')
    await expectName(await output(result.photos[0] ?? ''), plate)
  })

  test('no visible plate: the photo succeeds', async () => {
    await profile(GARAGE, null)
    const original = await photo()

    const result = await pack(original, '[simulate:no-plate]')

    expect(result.status).toBe('completed')
    expect(await output(result.photos[0] ?? '')).toEqual(original)
  })

  test('a plate still readable twice: the pack fails, one refund, nothing stored', async () => {
    await profile(GARAGE, null)

    const result = await pack(await photo(), '[simulate:plate-unmasked]')

    expect(result).toMatchObject({ status: 'failed', photos: [], attempts: 2, refunds: 1 })
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from storage.objects where bucket_id = $1 and name like $2`,
      [OUTPUTS, `${actors.userA.id}/${result.vehicleId}/%`],
    )
    expect(rows[0]?.n).toBe(0)
  })

  test('an upload that is neither JPEG nor PNG fails the pack', async () => {
    await profile(GARAGE, null)
    const webp = await new Image(40, 30).fill(GRAY).encodeWebP()

    const result = await pack(webp, null)

    expect(result).toMatchObject({ status: 'failed', refunds: 1 })
  })

  test('masking off: the output equals the original', async () => {
    await profile(GARAGE, await redLogo())
    const original = await photo()

    const result = await pack(original, null, false)

    expect(result.status).toBe('completed')
    expect(await output(result.photos[0] ?? '')).toEqual(original)
  })
})
