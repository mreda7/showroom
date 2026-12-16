// Receives the Checkout events of Stripe. A paid session grants its credits once, from the row that the
// function `checkout` created (`grant_checkout`); an expired or failed one closes its row. Any error
// answers 5xx, so Stripe delivers the event again; an event that can never apply answers 200 and is
// ignored, so Stripe stops. Only Stripe IDs are read: never the billing details of the event.

/** Raised by `grant` when no row has the session, for example after a deletion of the account. */
export class UnknownSession extends Error {
  constructor() {
    super('unknown_session')
  }
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The user of the row of this Checkout session, or null when there is none. */
  ownerOf(sessionId: string): Promise<string | null>
  /** Grants the credits of the row once, in one transaction, and completes it. Throws `UnknownSession`. */
  grant(sessionId: string): Promise<void>
  /** Moves the row, only if it is still `open`. */
  close(sessionId: string, status: 'expired' | 'failed'): Promise<void>
}

// The scheme of the `Stripe-Signature` header, checked on 2026-12-16:
// https://docs.stripe.com/webhooks#verify-manually — `t=<unix seconds>` and one or more
// `v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`; the default tolerance of the Stripe libraries is
// 300 seconds. An answer other than 2xx makes Stripe retry: https://docs.stripe.com/webhooks#retries
const TOLERANCE_SECONDS = 300
const MAX_BODY_BYTES = 256 * 1024

const GRANTS: readonly string[] = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
]
const CLOSES: Readonly<Record<string, 'expired' | 'failed'>> = {
  'checkout.session.expired': 'expired',
  'checkout.session.async_payment_failed': 'failed',
}

const STATUS = {
  bad_signature: 400,
  method_not_allowed: 405,
  body_too_large: 413,
  unexpected: 500,
  webhook_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

/** Why an event is ignored: logged, never answered. */
type IgnoredCode =
  | 'invalid_event'
  | 'livemode_mismatch'
  | 'other_event'
  | 'other_mode'
  | 'unknown_session'
  | 'wrong_user'

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, customer, session or payload. */
function log(error: string, status: number) {
  console.error(JSON.stringify({ error, status }))
}

function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  log(error, status)
  return json({ error }, status)
}

function ignore(code: IgnoredCode): Response {
  log(code, 200)
  return json({ ignored: true }, 200)
}

const encoder = new TextEncoder()

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(text))
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Compares in a time that depends on the length only. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Whether the header signs this raw body with the secret, within the tolerance of `now` (ms). */
async function verified(
  header: string | null,
  body: string,
  secret: string,
  now: number,
): Promise<boolean> {
  if (!header) return false
  let timestamp: string | undefined
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const [key, value] = part.split('=', 2).map((text) => text.trim())
    if (key === 't') timestamp = value
    if (key === 'v1' && value) signatures.push(value)
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false
  const expected = await hmac(secret, `${timestamp}.${body}`)
  let match = false
  // Every value is compared, so that the time does not tell which one matched.
  for (const signature of signatures) match = sameText(signature, expected) || match
  return match
}

/** The fields that the function reads, and nothing else. */
interface CheckoutEvent {
  type: string
  livemode: boolean
  session: {
    id: string
    mode: unknown
    paymentStatus: unknown
    clientReferenceId: unknown
  }
}

function readEvent(body: string): CheckoutEvent | null {
  let event: unknown
  try {
    event = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof event !== 'object' || event === null) return null
  const { id, type, livemode, data } = event as Record<string, unknown>
  if (typeof id !== 'string' || typeof type !== 'string' || typeof livemode !== 'boolean') {
    return null
  }
  const object = (data as { object?: unknown } | null | undefined)?.object
  if (typeof object !== 'object' || object === null) return null
  const session = object as Record<string, unknown>
  if (typeof session.id !== 'string') return null
  return {
    type,
    livemode,
    session: {
      id: session.id,
      mode: session.mode,
      paymentStatus: session.payment_status,
      clientReferenceId: session.client_reference_id,
    },
  }
}

/** `now` is in milliseconds. */
export async function handleWebhook(
  request: Request,
  store: Store,
  get: (name: string) => string | undefined,
  now: number,
): Promise<Response> {
  if (request.method !== 'POST') return fail('method_not_allowed')
  const secret = get('STRIPE_WEBHOOK_SECRET')
  if (!secret) return fail('webhook_unavailable')
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) {
    return fail('body_too_large')
  }

  try {
    // The raw body, before any parsing: the signature covers its exact bytes.
    const body = await request.text()
    if (encoder.encode(body).length > MAX_BODY_BYTES) return fail('body_too_large')
    if (!(await verified(request.headers.get('Stripe-Signature'), body, secret, now))) {
      return fail('bad_signature')
    }

    const event = readEvent(body)
    if (!event) return ignore('invalid_event')
    if (event.livemode !== (get('STRIPE_MODE') === 'live')) return ignore('livemode_mismatch')
    const grants = GRANTS.includes(event.type)
    const closes = CLOSES[event.type]
    if (!grants && !closes) return ignore('other_event')
    const { session } = event
    if (session.mode !== 'payment') return ignore('other_mode')

    // The row of the server decides who is credited; the event must name the same user.
    const owner = await store.ownerOf(session.id)
    if (!owner) return ignore('unknown_session')
    if (session.clientReferenceId !== owner) return ignore('wrong_user')

    if (closes) {
      await store.close(session.id, closes)
    } else if (event.type !== 'checkout.session.completed' || session.paymentStatus === 'paid') {
      // A completed session not yet paid waits for `async_payment_succeeded`.
      await store.grant(session.id)
    }
    return json({ received: true }, 200)
  } catch (error) {
    // The account was deleted in the meantime: its row went with it.
    if (error instanceof UnknownSession) return ignore('unknown_session')
    // The error may name the user or the session: it is not logged.
    return fail('unexpected')
  }
}
