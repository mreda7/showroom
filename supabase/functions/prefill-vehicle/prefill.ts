// Pre-fill of the make and model from the first photo of a draft, for a verified user with a credit.
// One attempt per draft, 20 a day: a second call for the draft returns the first outcome. A slow or
// failing provider answers 200 without suggestion, within 4 s, so that the form stays usable.

import { type Suggestion, validate, type Vision } from './vision.ts'

/** The server deadline: the client waits 5 s. */
export const PROVIDER_TIMEOUT_MS = 4000

export type Status = 'pending' | 'succeeded' | 'failed' | 'timed_out' | 'unavailable'

export interface Reservation {
  /** False when the draft already had an attempt: this is its outcome. */
  created: boolean
  status: Status
  make_model: string | null
}

export type Outcome = Suggestion & { status: Exclude<Status, 'pending'> }

/** The quota of 20 attempts in 24 hours is reached. */
export class QuotaExceeded extends Error {}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  isVerified(userId: string): Promise<boolean>
  balance(userId: string): Promise<number>
  /** Throws `QuotaExceeded`. */
  reserve(userId: string, draftId: string): Promise<Reservation>
  /** Deletes a reservation that was just created. */
  release(userId: string, draftId: string): Promise<void>
  /** The photo, or null when it does not exist. */
  download(path: string): Promise<{ bytes: Uint8Array; type: string } | null>
  finish(userId: string, draftId: string, outcome: Outcome): Promise<void>
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

type ErrorCode =
  | 'unauthorized'
  | 'wrong_user'
  | 'invalid_request'
  | 'not_verified'
  | 'no_credit'
  | 'quota_exceeded'
  | 'photo_not_found'
  | 'method_not_allowed'
  | 'unexpected'

// A draft whose first call is still running gets no suggestion: the contract has no `pending`.
const REASONS = {
  pending: 'failed',
  failed: 'failed',
  timed_out: 'timeout',
  unavailable: 'unavailable',
} as const

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, path, token, photo or answer of the provider. */
function fail(error: ErrorCode, status: number): Response {
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

function answer(status: Status, makeModel: string | null): Response {
  if (status === 'succeeded') return json({ suggestion: { make_model: makeModel } }, 200)
  return json({ suggestion: null, reason: REASONS[status] }, 200)
}

async function readBody(request: Request, userId: string) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null) return null
  const { draft_id: draftId, path } = body as Record<string, unknown>
  if (typeof draftId !== 'string' || typeof path !== 'string') return null
  if (!new RegExp(`^${UUID}$`).test(draftId)) return null
  // The prefix comes from the session: the path of another user is refused before any read.
  if (!new RegExp(`^${userId}/${draftId}/${UUID}$`).test(path)) return null
  return { draftId, path }
}

/** Asks the provider, cut at the deadline even if it ignores the signal. */
async function ask(vision: Vision | null, photo: { bytes: Uint8Array; type: string }) {
  if (!vision) return { status: 'unavailable' as const }
  // Like `AbortSignal.timeout`, but cleared once the provider answered.
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error('timeout'))
      reject(signal.reason)
    }, PROVIDER_TIMEOUT_MS)
  })
  try {
    const output = await Promise.race([vision.suggest(photo.bytes, photo.type, signal), deadline])
    const suggestion = validate(output)
    return suggestion ? { status: 'succeeded' as const, suggestion } : { status: 'failed' as const }
  } catch {
    // The error of the provider may repeat the photo or its answer: it is never logged.
    return { status: signal.aborted ? ('timed_out' as const) : ('failed' as const) }
  } finally {
    clearTimeout(timer)
  }
}

export async function handlePrefill(
  request: Request,
  store: Store,
  vision: Vision | null,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed', 405)

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized', 401)
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user', 409)
    const body = await readBody(request, userId)
    if (!body) return fail('invalid_request', 400)
    const { draftId, path } = body

    if (!(await store.isVerified(userId))) return fail('not_verified', 403)
    if ((await store.balance(userId)) <= 0) return fail('no_credit', 403)

    let reservation: Reservation
    try {
      reservation = await store.reserve(userId, draftId)
    } catch (error) {
      if (error instanceof QuotaExceeded) return fail('quota_exceeded', 429)
      throw error
    }
    if (!reservation.created) return answer(reservation.status, reservation.make_model)

    // From here the row is `pending`: an error must not leave it so, or the draft is never analysed.
    let asked = false
    try {
      const photo = await store.download(path)
      if (!photo) {
        await store.release(userId, draftId)
        return fail('photo_not_found', 404)
      }

      asked = true
      const result = await ask(vision, photo)
      const suggestion = 'suggestion' in result ? result.suggestion : null
      await store.finish(userId, draftId, {
        status: result.status,
        make_model: suggestion?.make_model ?? null,
        body_style: suggestion?.body_style ?? null,
        color: suggestion?.color ?? null,
      })
      if (result.status !== 'succeeded') {
        console.error(JSON.stringify({ error: REASONS[result.status], status: 200 }))
      }
      return answer(result.status, suggestion?.make_model ?? null)
    } catch (error) {
      // Before the provider, the draft may try again; after it, the attempt counts as failed.
      await (
        asked
          ? store.finish(userId, draftId, {
              status: 'failed',
              make_model: null,
              body_style: null,
              color: null,
            })
          : store.release(userId, draftId)
      ).catch(() => {})
      throw error
    }
  } catch {
    // The error may name the user or the path: it is not logged.
    return fail('unexpected', 500)
  }
}
