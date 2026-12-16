// The demo of a visitor without an account: one photo and a decor in, a 60 s signed URL of a watermarked
// preview out, in one synchronous request. The function is anonymous by design, so every check of the
// configuration and of the input comes before the reservation, and the reservation limits by IP
// (supabase/migrations/*_demo_attempts.sql). It reads no account data: a session is ignored.

import { detectType, MAX_BYTES, readAtMost, readImageHeader } from '../_shared/image.ts'
import { clientIpHmac } from './client-ip.ts'

export type Decor = 'modern_showroom' | 'bright_studio' | 'clean_outdoor'

/** Under the 150 s of a Supabase Edge Function on the Free plan, with time to store the preview. */
export const DEADLINE_MS = 140_000
/** The largest width or height of the photo, in pixels, as for the vehicle photos. */
export const MAX_SIDE = 1024
/** The IP secret is 32 random bytes; a shorter one is a mistake. */
const MIN_SECRET_LENGTH = 32
/** The cap is an SQL `integer`. */
const MAX_CAP = 2_147_483_647

/** The final, watermarked JPEG. Throws on any failure: provider, timeout, or a plate it cannot mask. */
export type Generate = (input: {
  photo: Uint8Array
  decor: Decor
  simulate: string | null
  signal: AbortSignal
}) => Promise<Uint8Array>

/** The reservation refused: the code of `reserve_demo_attempt`. */
export class Refused extends Error {
  constructor(readonly code: RefusalCode) {
    super(code)
  }
}

export const REFUSAL_CODES = [
  'demo_used',
  'demo_limit',
  'demo_in_progress',
  'daily_cap_reached',
] as const
export type RefusalCode = (typeof REFUSAL_CODES)[number]

/** The four demo operations, with the service role. Nothing else of the database. */
export interface DemoStore {
  /** The ID of a new attempt in progress, with the campaign of its address. Throws `Refused`. */
  reserve(ipHmac: string, cap: number, campaign?: Campaign): Promise<string>
  /** False when the attempt had already ended. */
  finish(id: string, succeeded: boolean): Promise<boolean>
  /** Writes `demo/<id>.jpg`. */
  upload(id: string, bytes: Uint8Array): Promise<void>
  /** A URL of `demo/<id>.jpg`, valid 60 s. */
  sign(id: string): Promise<string>
}

export interface Deps {
  store: DemoStore
  generate: Generate
  get: (name: string) => string | undefined
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-demo-decor, x-demo-simulate, x-demo-test-ip',
}

/** The campaign keys of the address, as the client sends them; the database keeps the valid values. */
export type Campaign = Partial<Record<(typeof CAMPAIGN_KEYS)[number], string>>
const CAMPAIGN_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const

/**
 * The campaign values of the query, or nothing. `campaign_of()` keeps the valid ones: a wrong value is
 * dropped, never refused. They are never logged.
 */
function campaignOf(request: Request): Campaign | undefined {
  const query = new URL(request.url).searchParams
  const campaign: Campaign = {}
  for (const key of CAMPAIGN_KEYS) {
    const value = query.get(key)
    if (value) campaign[key] = value
  }
  return Object.keys(campaign).length > 0 ? campaign : undefined
}

const DECORS: readonly string[] = ['modern_showroom', 'bright_studio', 'clean_outdoor']
const SIMULATIONS: readonly string[] = ['photo-fail', 'no-plate', 'plate-unmasked']

const STATUS = {
  invalid_input: 400,
  method_not_allowed: 405,
  demo_in_progress: 409,
  too_large: 413,
  unsupported_type: 415,
  invalid_image: 422,
  demo_used: 429,
  demo_limit: 429,
  unexpected: 500,
  generation_failed: 502,
  demo_unavailable: 503,
  daily_cap_reached: 503,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no IP, HMAC, path, URL or provider body. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

/** Both providers are simulated or have their key, as in generate-vehicle-pack/start.ts. */
function providersConfigured(get: Deps['get']): boolean {
  const image = get('IMAGE_PROVIDER') === 'simulated' || Boolean(get('PHOTOROOM_API_KEY'))
  const vision = get('VISION_PROVIDER') === 'simulated' || Boolean(get('OPENAI_API_KEY'))
  return image && vision
}

/** The test header is trusted on the local stack only: never with a real provider or a hosted URL. */
function trustTestIp(get: Deps['get']): boolean {
  if (get('DEMO_TRUST_TEST_IP') !== 'true' || get('IMAGE_PROVIDER') !== 'simulated') return false
  const url = get('SUPABASE_URL') ?? ''
  if (!URL.canParse(url)) return false
  const host = new URL(url).hostname
  return host !== 'supabase.co' && !host.endsWith('.supabase.co')
}

function readCap(get: Deps['get']): number | null {
  const value = get('DEMO_DAILY_CAP') ?? ''
  if (!/^\d+$/.test(value)) return null
  const cap = Number(value)
  return cap <= MAX_CAP ? cap : null
}

/** The media type without its parameters, in lowercase. */
function mediaType(request: Request): string {
  return (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
}

/** The generation, rejected at the deadline even if it ignores the signal. */
async function generateBefore(deps: Deps, input: Omit<Parameters<Generate>[0], 'signal'>) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('deadline'))
    }, DEADLINE_MS)
  })
  try {
    return await Promise.race([deps.generate({ ...input, signal: controller.signal }), deadline])
  } finally {
    clearTimeout(timer)
  }
}

export async function handleDemo(request: Request, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  const started = Date.now()
  const { get, store } = deps
  try {
    // The configuration, before the body: a demo that cannot be limited is off.
    const secret = get('DEMO_IP_SECRET') ?? ''
    const cap = readCap(get)
    if (secret.length < MIN_SECRET_LENGTH || cap === null || !providersConfigured(get)) {
      return fail('demo_unavailable')
    }
    const hmac = await clientIpHmac(request, { trustTestIp: trustTestIp(get) }, secret)
    if (!hmac) return fail('demo_unavailable')

    // The input, before the reservation: an invalid input never uses an attempt.
    const decor = request.headers.get('X-Demo-Decor') ?? ''
    if (mediaType(request) !== 'image/jpeg' || !DECORS.includes(decor)) {
      return fail('invalid_input')
    }
    const photo = await readAtMost(request.body, MAX_BYTES)
    if (!photo) return fail('too_large')
    if (!detectType(photo, ['image/jpeg'])) return fail('unsupported_type')
    // The client removes the metadata (GPS position) and fits the size: the server checks it did.
    const header = readImageHeader(photo, 'image/jpeg')
    if (!header || header.width > MAX_SIDE || header.height > MAX_SIDE || header.metadata) {
      return fail('invalid_image')
    }
    const asked = request.headers.get('X-Demo-Simulate') ?? ''
    const simulate =
      get('IMAGE_PROVIDER') === 'simulated' && SIMULATIONS.includes(asked) ? asked : null

    let id: string
    try {
      id = await store.reserve(hmac, cap, campaignOf(request))
    } catch (error) {
      if (error instanceof Refused) return fail(error.code)
      throw error
    }

    let succeeded = false
    try {
      let preview: Uint8Array
      try {
        preview = await generateBefore(deps, { photo, decor: decor as Decor, simulate })
        await store.upload(id, preview)
      } catch {
        // The error may echo a provider body: it is not logged.
        return fail('generation_failed')
      }
      const previewUrl = await store.sign(id)
      await store.finish(id, true)
      succeeded = true
      console.log(JSON.stringify({ status: 200, duration: Date.now() - started }))
      return json({ previewUrl }, 200)
    } finally {
      // A failure never uses the demo; the purge deletes what is left after 24 hours.
      if (!succeeded) await store.finish(id, false).catch(() => false)
    }
  } catch {
    // The error may name a path or an address: it is not logged.
    return fail('unexpected')
  }
}
