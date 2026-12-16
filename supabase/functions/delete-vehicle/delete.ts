// Deletion of a vehicle by its owner: first its files, then its prefill and its row, so that a failure
// leaves a row to delete again. A vehicle still processing is refused. The user comes from the token
// only, and every path from the row of that user or from the prefix `<user id>/<vehicle id>/`: never
// from the request. The credit entries stay; the database only empties their link to the vehicle.

export type VehicleStatus = 'processing' | 'completed' | 'failed'

export interface Vehicle {
  status: VehicleStatus
  /** Names in raw-uploads. */
  originalPhotos: string[]
  /** The idempotency key of the vehicle, which is the draft of its prefill. */
  draftId: string
}

export type Bucket = 'raw-uploads' | 'showroom-outputs'

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** A vehicle of this user only. */
  findVehicle(userId: string, vehicleId: string): Promise<Vehicle | null>
  /** Those of `paths` that another vehicle of the user lists. */
  sharedPhotos(userId: string, vehicleId: string, paths: string[]): Promise<string[]>
  /** The names of the files of showroom-outputs under this folder. */
  listOutputs(folder: string): Promise<string[]>
  /** Removes these files in one call. */
  remove(bucket: Bucket, paths: string[]): Promise<void>
  deletePrefill(userId: string, draftId: string): Promise<void>
  /** Deletes the row unless it is processing; false when no row was deleted. */
  deleteVehicle(userId: string, vehicleId: string): Promise<boolean>
}

// Bearer tokens only, no cookies: any origin may call.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
}

const IS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const STATUS = {
  invalid_request: 400,
  unauthorized: 401,
  not_found: 404,
  method_not_allowed: 405,
  processing: 409,
  unexpected: 500,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, vehicle, path or token. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

/** `{ "vehicleId": "<uuid>" }` and nothing else, or null. */
async function readVehicleId(request: Request): Promise<string | null> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const keys = Object.keys(body)
  const { vehicleId } = body as { vehicleId?: unknown }
  if (keys.length !== 1 || typeof vehicleId !== 'string') return null
  return IS_UUID.test(vehicleId) ? vehicleId : null
}

export async function handleDelete(request: Request, store: Store): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized')

    const vehicleId = await readVehicleId(request)
    if (!vehicleId) return fail('invalid_request')

    const vehicle = await store.findVehicle(userId, vehicleId)
    if (!vehicle) return fail('not_found')
    if (vehicle.status === 'processing') return fail('processing')

    const outputs = await store.listOutputs(`${userId}/${vehicleId}`)
    if (outputs.length > 0) await store.remove('showroom-outputs', outputs)

    const own = vehicle.originalPhotos.filter((path) => path.startsWith(`${userId}/`))
    const shared = own.length > 0 ? await store.sharedPhotos(userId, vehicleId, own) : []
    const originals = own.filter((path) => !shared.includes(path))
    if (originals.length > 0) await store.remove('raw-uploads', originals)

    await store.deletePrefill(userId, vehicle.draftId)
    if (!(await store.deleteVehicle(userId, vehicleId))) return fail('not_found')
    return json({ deleted: vehicleId }, 200)
  } catch {
    // The error may name the user, the vehicle or a path: it is not logged.
    return fail('unexpected')
  }
}
