// Opens a Stripe Checkout for an offer: a payment for Discovery, a subscription for Starter and Pro. The
// server chooses the price from the offer, and the return URLs from the `Origin` header: the client sends
// only `{ offer }`. An offer that the catalogue does not sell is refused. A garage buys Discovery once:
// the table `checkout_sessions` decides it, under a per-user lock (`reserve_checkout`), and a session
// still open is reused, so that parallel requests create at most one. A garage has one subscription at
// most: Starter and Pro share one session in progress, and a subscription that has not ended, in the
// database or in Stripe, refuses both. Credits come later, from the webhook: for a subscription, from
// its paid invoices.

import type { Offer, Payments } from '../_shared/payments.ts'

export interface Reservation {
  id: string
  status: 'creating' | 'open'
  /** Null while `creating`. */
  sessionId: string | null
}

/**
 * `reserve` refused: Discovery already bought, a subscription not ended, another request creating, or
 * too many sessions.
 */
export class Refused extends Error {
  constructor(
    readonly code: 'already_bought' | 'already_subscribed' | 'checkout_busy' | 'rate_limited',
  ) {
    super(code)
  }
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** From the account itself, never from the token. */
  isVerified(userId: string): Promise<boolean>
  /** Null when the user has no garage profile. */
  customerOf(userId: string): Promise<{ customer: string | null } | null>
  /** Stores the customer if the profile has none yet, and returns the one stored. */
  saveCustomer(userId: string, customer: string): Promise<string>
  /** The open row of the offer, or a new `creating` one. Throws `Refused`. */
  reserve(userId: string, offer: Offer, credits: number): Promise<Reservation>
  /** A `creating` row gets its Stripe session. */
  open(id: string, sessionId: string, expiresAt: Date): Promise<void>
  /** Moves the row, only if it is still in `from`. */
  close(
    id: string,
    from: Reservation['status'],
    status: 'complete' | 'expired' | 'failed',
  ): Promise<void>
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

const OFFERS: readonly string[] = ['discovery', 'starter', 'pro']
/** Every provider call is cut here, whatever the provider does. */
const PROVIDER_TIMEOUT_MS = 10_000

const STATUS = {
  invalid_input: 400,
  unauthorized: 401,
  unverified: 403,
  origin_not_allowed: 403,
  method_not_allowed: 405,
  already_bought: 409,
  already_subscribed: 409,
  checkout_busy: 409,
  no_profile: 409,
  offer_unavailable: 409,
  wrong_user: 409,
  rate_limited: 429,
  unexpected: 500,
  payments_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, customer, Stripe object or Stripe message. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

/** A provider error, kept apart from the errors of the store. */
class ProviderFailed extends Error {}

/** Runs a provider call within the timeout; any failure becomes `ProviderFailed`. */
async function provider<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ProviderFailed()), PROVIDER_TIMEOUT_MS)
  })
  try {
    return await Promise.race([run(), timeout])
  } catch {
    throw new ProviderFailed()
  } finally {
    clearTimeout(timer)
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether the origin is one of `APP_ORIGINS`: exact origins, comma-separated. One `*` in an entry
 * matches `[a-z0-9-]+` inside one host label, for the preview addresses.
 */
export function originAllowed(origin: string | null, list: string | undefined): boolean {
  if (!origin || !list) return false
  return list
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry.split('*').length <= 2)
    .some((entry) => {
      const pattern = entry.split('*').map(escape).join('[a-z0-9-]+')
      return new RegExp(`^${pattern}$`).test(origin)
    })
}

/** The offer of a body that is exactly `{ offer }`, or null. */
async function readOffer(request: Request): Promise<string | null> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const keys = Object.keys(body)
  const { offer } = body as Record<string, unknown>
  if (keys.length !== 1 || keys[0] !== 'offer') return null
  return typeof offer === 'string' && OFFERS.includes(offer) ? offer : null
}

export async function handleCheckout(
  request: Request,
  store: Store,
  payments: Payments | null,
  get: (name: string) => string | undefined,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  // The `creating` row of this request: released on any failure.
  let creating: string | null = null
  try {
    const origin = request.headers.get('Origin')
    if (!originAllowed(origin, get('APP_ORIGINS')) || !origin) return fail('origin_not_allowed')

    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized')
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user')
    const offer = await readOffer(request)
    if (!offer) return fail('invalid_input')

    if (!(await store.isVerified(userId))) return fail('unverified')
    const profile = await store.customerOf(userId)
    if (!profile) return fail('no_profile')
    if (!payments) return fail('payments_unavailable')

    const chosen = offer as Offer
    const entry = await provider(() => payments.price(chosen))
    if (!entry) return fail('offer_unavailable')
    const { price, credits } = entry

    // At most twice: an open row whose session expired is replaced once.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const row = await store.reserve(userId, chosen, credits)
      if (row.status === 'creating') creating = row.id
      // Under the reservation: a subscription that Stripe holds and the webhook has not stored yet.
      const known = profile.customer
      if (chosen !== 'discovery' && known) {
        if (await provider(() => payments.hasSubscription(known))) {
          if (creating) await store.close(creating, 'creating', 'failed')
          creating = null
          return fail('already_subscribed')
        }
      }
      if (row.status === 'open' && row.sessionId) {
        const sessionId = row.sessionId
        const found = await provider(() => payments.findSession(sessionId))
        if (found.status === 'open' && found.url) return json({ url: found.url, reused: true }, 200)
        if (found.status === 'complete') {
          await store.close(row.id, 'open', 'complete')
          return fail('already_bought')
        }
        await store.close(row.id, 'open', 'expired')
        continue
      }

      let customer = profile.customer
      if (!customer) {
        const created = await provider(() => payments.createCustomer(userId))
        customer = await store.saveCustomer(userId, created)
      }
      const input = { offer: chosen, price, customer, userId, checkoutId: row.id, origin }
      const session = await provider(() => payments.createSession(input))
      await store.open(row.id, session.id, session.expiresAt)
      creating = null
      return json({ url: session.url, reused: false }, 200)
    }
    // A parallel request replaced the session in the meantime.
    return fail('checkout_busy')
  } catch (error) {
    if (creating) await store.close(creating, 'creating', 'failed').catch(() => {})
    if (error instanceof Refused) return fail(error.code)
    if (error instanceof ProviderFailed) return fail('payments_unavailable')
    // The error may name the user or the customer: it is not logged.
    return fail('unexpected')
  }
}
