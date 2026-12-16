// Starts the generation of a vehicle pack: checks the request, the photos in storage and the credits,
// then creates the vehicle in `processing` and debits its credit in one transaction. Answers at once:
// the job runner does the work, and the client reads the result through RLS. No provider call here.

export type Decor = 'modern_showroom' | 'bright_studio' | 'clean_outdoor'
export type VehicleStatus = 'processing' | 'completed' | 'failed'

export interface Specs {
  year: number | null
  mileage: number | null
  fuel_gearbox: string | null
  price: number | null
  notes: string | null
}

/** What the vehicle is made of. */
export interface Pack {
  title: string | null
  specs: Specs
  preset: Decor
  maskPlate: boolean
  photos: string[]
}

export interface Started {
  id: string
  status: VehicleStatus
}

export interface Vehicle extends Pack, Started {
  createdAt: Date
}

/** The debit of `start` refused: no credit, or too many photos for a trial credit. */
export class Refused extends Error {
  constructor(readonly code: 'no_credit' | 'photo_limit') {
    super(code)
  }
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** From the account itself, never from the token. */
  isVerified(userId: string): Promise<boolean>
  findByKey(userId: string, key: string): Promise<Started | null>
  /** A vehicle of this user only. */
  findVehicle(userId: string, vehicleId: string): Promise<Vehicle | null>
  /** The URL and the secret of the worker are set. */
  workerConfigured(): Promise<boolean>
  /** Failed vehicles of the user created in the last 24 hours. */
  recentFailures(userId: string): Promise<number>
  /** The full names of the uploads stored in this folder of raw-uploads. */
  listDraft(userId: string, draftId: string): Promise<string[]>
  /** `paid`: a subscription or purchase credit is left. */
  credits(userId: string): Promise<{ balance: number; paid: boolean }>
  /** Creates and debits, or returns the vehicle of the same key. Throws `Refused`. */
  start(userId: string, key: string, pack: Pack): Promise<Started>
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const IS_UUID = new RegExp(`^${UUID}$`)
const DECORS: readonly string[] = ['modern_showroom', 'bright_studio', 'clean_outdoor']
const MAX_PHOTOS = 6
const TRIAL_MAX_PHOTOS = 4
/** Refunded failures cost nothing: past this, the user waits instead of paying for provider calls. */
const MAX_RECENT_FAILURES = 3
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000
const SPEC_KEYS = ['year', 'mileage', 'fuel_gearbox', 'price', 'notes'] as const
const FIRST_KEYS = [
  'idempotencyKey',
  'draftId',
  'photos',
  'specs',
  'makeModel',
  'decor',
  'maskPlate',
]
const RETRY_KEYS = ['idempotencyKey', 'retryOf']
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

const STATUS = {
  invalid_input: 400,
  unauthorized: 401,
  no_credit: 402,
  unverified: 403,
  foreign_path: 403,
  not_found: 404,
  method_not_allowed: 405,
  photos_mismatch: 409,
  not_failed: 409,
  wrong_user: 409,
  photos_gone: 410,
  photo_limit: 422,
  rate_limited: 429,
  unexpected: 500,
  generation_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, path, specs or token. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

type Body =
  | { kind: 'first'; key: string; draftId: string; photos: string[]; pack: Omit<Pack, 'photos'> }
  | { kind: 'retry'; key: string; retryOf: string }

const hasExactly = (value: object, keys: readonly string[]) => {
  const present = Object.keys(value)
  return present.length === keys.length && keys.every((key) => present.includes(key))
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function integer(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null || value === undefined) return null
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
    ? (value as number)
    : undefined
}

function text(value: unknown, max: number, allowControls = true): string | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || value.length > max) return undefined
  if (!allowControls && CONTROL.test(value)) return undefined
  return value
}

/** Each key is optional and nullable; an unknown key or a value out of bounds is refused. */
function readSpecs(value: unknown): Specs | null {
  if (!isObject(value)) return null
  if (Object.keys(value).some((key) => !(SPEC_KEYS as readonly string[]).includes(key))) return null
  const specs = {
    year: integer(value.year, 1900, new Date().getFullYear() + 1),
    mileage: integer(value.mileage, 0, 999_999),
    fuel_gearbox: text(value.fuel_gearbox, 60),
    price: integer(value.price, 1, 9_999_999),
    notes: text(value.notes, 500, false),
  }
  return Object.values(specs).includes(undefined) ? null : (specs as Specs)
}

async function readBody(request: Request): Promise<Body | null> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return null
  }
  if (!isObject(body)) return null
  const key = body.idempotencyKey
  if (typeof key !== 'string' || !IS_UUID.test(key)) return null

  if (hasExactly(body, RETRY_KEYS)) {
    const { retryOf } = body
    return typeof retryOf === 'string' && IS_UUID.test(retryOf)
      ? { kind: 'retry', key, retryOf }
      : null
  }
  if (!hasExactly(body, FIRST_KEYS)) return null

  const { draftId, photos, makeModel, decor, maskPlate } = body
  // A first generation is keyed by its draft: the same draft gives the same vehicle.
  if (draftId !== key) return null
  if (!Array.isArray(photos) || !photos.every((photo) => typeof photo === 'string')) return null
  if (makeModel !== null && typeof makeModel !== 'string') return null
  const title = makeModel?.trim() ?? ''
  if (title.length > 80) return null
  if (typeof decor !== 'string' || !DECORS.includes(decor)) return null
  if (typeof maskPlate !== 'boolean') return null
  const specs = readSpecs(body.specs)
  if (!specs) return null

  return {
    kind: 'first',
    key,
    draftId,
    photos: photos as string[],
    pack: { title: title || null, specs, preset: decor as Decor, maskPlate },
  }
}

/** Both providers are simulated or have their key. */
function providersConfigured(get: (name: string) => string | undefined): boolean {
  const image = get('IMAGE_PROVIDER') === 'simulated' || Boolean(get('PHOTOROOM_API_KEY'))
  const vision = get('VISION_PROVIDER') === 'simulated' || Boolean(get('OPENAI_API_KEY'))
  return image && vision
}

/** The photos of a first generation, or the error. Their set must be exactly the stored uploads. */
async function checkPhotos(
  store: Store,
  userId: string,
  draftId: string,
  photos: string[],
): Promise<ErrorCode | null> {
  const own = new RegExp(`^${userId}/${draftId}/${UUID}$`)
  if (photos.some((path) => !own.test(path))) return 'foreign_path'
  if (photos.length === 0 || photos.length > MAX_PHOTOS) return 'photos_mismatch'
  const sent = new Set(photos)
  if (sent.size !== photos.length) return 'photos_mismatch'
  const stored = new Set(await store.listDraft(userId, draftId))
  if (stored.size !== sent.size || photos.some((path) => !stored.has(path))) {
    return 'photos_mismatch'
  }
  return null
}

/** The pack of a failed vehicle to generate again, or the error. */
async function retryPack(
  store: Store,
  userId: string,
  vehicleId: string,
): Promise<Pack | ErrorCode> {
  const failed = await store.findVehicle(userId, vehicleId)
  if (!failed) return 'not_found'
  if (failed.status !== 'failed') return 'not_failed'
  if (Date.now() - failed.createdAt.getTime() >= RETRY_WINDOW_MS) return 'photos_gone'
  const folders = [...new Set(failed.photos.map((path) => path.split('/')[1] ?? ''))]
  const stored = new Set(
    (await Promise.all(folders.map((folder) => store.listDraft(userId, folder)))).flat(),
  )
  if (failed.photos.some((path) => !stored.has(path))) return 'photos_gone'
  const { title, specs, preset, maskPlate, photos } = failed
  return { title, specs, preset, maskPlate, photos }
}

export async function handleStart(
  request: Request,
  store: Store,
  get: (name: string) => string | undefined,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized')
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user')
    const body = await readBody(request)
    if (!body) return fail('invalid_input')

    if (!(await store.isVerified(userId))) return fail('unverified')

    // The same key returns its vehicle, whatever the body says now.
    const existing = await store.findByKey(userId, body.key)
    if (existing) return json({ vehicleId: existing.id, status: existing.status }, 200)

    if (!providersConfigured(get) || !(await store.workerConfigured())) {
      return fail('generation_unavailable')
    }
    if ((await store.recentFailures(userId)) >= MAX_RECENT_FAILURES) return fail('rate_limited')

    let pack: Pack
    if (body.kind === 'first') {
      const error = await checkPhotos(store, userId, body.draftId, body.photos)
      if (error) return fail(error)
      pack = { ...body.pack, photos: body.photos }
    } else {
      const retry = await retryPack(store, userId, body.retryOf)
      if (typeof retry === 'string') return fail(retry)
      pack = retry
    }

    // A parallel call with the same key may have used the credit for this very vehicle.
    const refuse = async (code: Refused['code']) => {
      const created = await store.findByKey(userId, body.key)
      return created ? json({ vehicleId: created.id, status: created.status }, 200) : fail(code)
    }

    const { balance, paid } = await store.credits(userId)
    if (balance <= 0) return await refuse('no_credit')
    if (pack.photos.length > (paid ? MAX_PHOTOS : TRIAL_MAX_PHOTOS)) {
      return await refuse('photo_limit')
    }

    try {
      const started = await store.start(userId, body.key, pack)
      return json({ vehicleId: started.id, status: started.status }, 200)
    } catch (error) {
      // The debit checks again, under its lock.
      if (error instanceof Refused) return await refuse(error.code)
      throw error
    }
  } catch {
    // The error may name the user or a path: it is not logged.
    return fail('unexpected')
  }
}
