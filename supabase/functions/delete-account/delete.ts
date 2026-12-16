// Deletion of an account by its owner: first the Stripe subscriptions and open Checkout sessions, then
// every file of the user, then the auth user, whose rows go by cascade. Each step is safe to run
// again, so that a failure leaves a session to confirm again with.
// The user comes from the token only, confirmed by the `X-Garage-Owner` header: a session swapped in
// another tab never deletes the other account. The sign-in must be recent and not a recovery link. The
// credit entries stay, without owner: the database empties their link. The Stripe customer and its
// invoices stay too, for the accounts.

import type { CustomerPayments } from '../_shared/payments.ts'

export type Bucket = 'raw-uploads' | 'showroom-outputs' | 'garage-logos'

export interface StoredFile {
  bucket: Bucket
  /** The name in the bucket, `<user id>/…`. */
  name: string
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  hasProcessingVehicle(userId: string): Promise<boolean>
  /** Files whose first folder is the user, up to 1000. */
  listFiles(userId: string): Promise<StoredFile[]>
  /** Removes these files in one call. A file already gone is not an error. */
  remove(bucket: Bucket, names: string[]): Promise<void>
  /** Hard deletion of the auth user. */
  deleteUser(userId: string): Promise<void>
}

/** The billing rows of the user. */
export interface Billing {
  /** The Stripe customer of the garage, or null when the user never went to Checkout. */
  customer: string | null
  /** The Stripe IDs of the `open` rows of `checkout_sessions`. */
  openSessions: string[]
}

/** The closing of the customer: the rows from Supabase, and the provider, null when not configured. */
export interface AccountBilling {
  store: { billingOf(userId: string): Promise<Billing> }
  payments: CustomerPayments | null
}

// Bearer tokens only, no cookies: any origin may call.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

/** As `secure_password_change` of the auth server: a sign-in of the last day. */
const MAX_SIGN_IN_AGE_SECONDS = 24 * 60 * 60
/**
 * A password or Google. An email link is not a sign-in: the auth server names a recovery link
 * `recovery`, or `otp` when the link is verified with its hash, as the application does.
 */
const SIGN_IN_METHODS = new Set(['password', 'oauth'])
const BATCH = 100
const MAX_ROUNDS = 10

const STATUS = {
  unauthorized: 401,
  reauthentication_needed: 403,
  method_not_allowed: 405,
  wrong_user: 409,
  processing: 409,
  payments_unavailable: 503,
  unexpected: 500,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, path or token. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

interface SignIn {
  method: string
  timestamp: number
}

/**
 * Whether the latest sign-in of the token, its newest `amr` entry, is recent and not an email link.
 * The token is already verified by the gateway and by `findUser`: its payload is only read here.
 */
export function isRecentSignIn(token: string, nowSeconds: number): boolean {
  let amr: unknown
  try {
    const payload = token.split('.')[1] ?? ''
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    amr = (JSON.parse(atob(base64)) as { amr?: unknown }).amr
  } catch {
    return false
  }
  if (!Array.isArray(amr)) return false
  const latest = (amr as Partial<SignIn>[])
    .filter((entry): entry is SignIn => {
      return typeof entry?.method === 'string' && typeof entry.timestamp === 'number'
    })
    .reduce<SignIn | undefined>((newest, entry) => {
      return !newest || entry.timestamp > newest.timestamp ? entry : newest
    }, undefined)
  if (!latest || !SIGN_IN_METHODS.has(latest.method)) return false
  return nowSeconds - latest.timestamp <= MAX_SIGN_IN_AGE_SECONDS
}

/** Removes the files of the user until none is listed; false when some remain after the last round. */
async function removeFiles(store: Store, userId: string): Promise<boolean> {
  for (let round = 0; ; round += 1) {
    const files = await store.listFiles(userId)
    if (files.length === 0) return true
    if (round === MAX_ROUNDS) return false
    const buckets = new Map<Bucket, string[]>()
    for (const { bucket, name } of files) {
      // Only the folder of this user, whatever the listing gives.
      if (!name.startsWith(`${userId}/`)) continue
      buckets.set(bucket, [...(buckets.get(bucket) ?? []), name])
    }
    if (buckets.size === 0) return false
    for (const [bucket, names] of buckets) {
      for (let start = 0; start < names.length; start += BATCH) {
        await store.remove(bucket, names.slice(start, start + BATCH))
      }
    }
  }
}

/** Closes the customer of the user, if any; false when the provider is missing or fails. */
async function closeCustomer({ store, payments }: AccountBilling, userId: string) {
  const { customer, openSessions } = await store.billingOf(userId)
  if (!customer) return true
  if (!payments) return false
  try {
    await payments.closeCustomer(customer, openSessions)
    return true
  } catch {
    // The error of the provider is not logged: only the code of the answer.
    return false
  }
}

export async function handleDeleteAccount(
  request: Request,
  store: Store,
  billing?: AccountBilling,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!token || !userId) return fail('unauthorized')
    if (request.headers.get('X-Garage-Owner') !== userId) return fail('wrong_user')
    if (!isRecentSignIn(token, Math.floor(Date.now() / 1000))) {
      return fail('reauthentication_needed')
    }
    if (await store.hasProcessingVehicle(userId)) return fail('processing')

    // Before any file: a failure leaves the account whole, and a retry repeats the step safely.
    if (billing && !(await closeCustomer(billing, userId))) return fail('payments_unavailable')

    if (!(await removeFiles(store, userId))) return fail('unexpected')
    await store.deleteUser(userId)
    return json({ deleted: true }, 200)
  } catch {
    // The error may name the user or a path: it is not logged.
    return fail('unexpected')
  }
}
