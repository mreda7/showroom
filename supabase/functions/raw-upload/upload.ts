// Upload of a vehicle photo, before its generation. The bucket only checks the type that the client
// declares, so this function reads the real type, the size in pixels and the metadata from the bytes,
// then writes the file with the service role. The server builds the path from the session and two
// UUIDs: the client never sends a file name. Sending the same photo again replaces it, so that a
// client may retry after a lost answer.

import {
  detectType,
  type ImageType,
  MAX_BYTES,
  readAtMost,
  readImageHeader,
} from '../_shared/image.ts'

/** The largest width or height, in pixels: the client fits the photos within 1024 × 1024. */
export const MAX_SIDE = 1024
/** Photos in one draft. */
export const MAX_DRAFT_PHOTOS = 6
/** Uploads of one user in a rolling 24 hours. */
export const MAX_DAILY_UPLOADS = 60

export interface Counts {
  /** The photo is already stored: sending it again replaces it, and is never capped. */
  photoExists: boolean
  draftPhotos: number
  /** Objects of the user created in the last 24 hours. */
  recentUploads: number
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  countUploads(userId: string, draftId: string, photoId: string): Promise<Counts>
  /** Writes the file at the path, replacing the old one. */
  savePhoto(path: string, bytes: Uint8Array, type: ImageType): Promise<void>
}

// Bearer tokens only, no cookies: any origin may call.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner, x-draft-id, x-photo-id',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type ErrorCode =
  | 'unauthorized'
  | 'wrong_user'
  | 'draft_full'
  | 'invalid_request'
  | 'too_large'
  | 'unsupported_type'
  | 'invalid_image'
  | 'quota_exceeded'
  | 'method_not_allowed'
  | 'unexpected'

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, path, token or byte of the file. */
function fail(error: ErrorCode, status: number): Response {
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

export async function handleUpload(request: Request, store: Store): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed', 405)

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized', 401)
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user', 409)
    const draftId = request.headers.get('X-Draft-Id') ?? ''
    const photoId = request.headers.get('X-Photo-Id') ?? ''
    if (!UUID.test(draftId) || !UUID.test(photoId)) return fail('invalid_request', 400)

    const bytes = await readAtMost(request.body, MAX_BYTES)
    if (!bytes) return fail('too_large', 413)
    const type = detectType(bytes)
    if (!type) return fail('unsupported_type', 415)
    // The client removes the metadata (GPS position) and fits the size: the server checks it did.
    const header = readImageHeader(bytes, type)
    if (!header || header.width > MAX_SIDE || header.height > MAX_SIDE || header.metadata) {
      return fail('invalid_image', 422)
    }

    // Two parallel requests may both pass a cap: the generation counts the photos again.
    const counts = await store.countUploads(userId, draftId, photoId)
    if (!counts.photoExists) {
      if (counts.draftPhotos >= MAX_DRAFT_PHOTOS) return fail('draft_full', 409)
      if (counts.recentUploads >= MAX_DAILY_UPLOADS) return fail('quota_exceeded', 429)
    }

    const path = `${userId}/${draftId}/${photoId}`
    await store.savePhoto(path, bytes, type)
    return json({ path }, 200)
  } catch {
    // The error may name the user or the path: it is not logged.
    return fail('unexpected', 500)
  }
}
