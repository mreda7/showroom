// Receives the Checkout and subscription events of Stripe. A paid Discovery session grants its credits
// once, from the row that the function `checkout` created (`grant_checkout`); an expired or failed one
// closes its row. A subscription session only completes or expires its row: its credits come from the
// invoices. A `customer.subscription.*` event stores the subscription as Stripe holds it now
// (`sync_subscription`); an `invoice.paid` of a creation or a renewal grants the credits of the plan
// once, until the end of the paid period (`grant_invoice`). A user has one non-ended subscription at
// most: when a sync finds two, the newer one is cancelled at once in Stripe, its credits stay, and any
// refund is done by hand (`duplicate_subscription`). The user is always the one of the Stripe
// customer. Any error answers 5xx, so Stripe delivers the event again; an event that can never apply
// answers 200 and is ignored, so Stripe stops. Only Stripe IDs are read: never the billing details.

import { type Offer, type SubscriptionPayments } from '../_shared/payments.ts'
import { STRIPE_VERSION } from '../_shared/stripe.ts'
import {
  grantsCredits,
  readIds,
  readInvoiceGrant,
  readSubscription,
  type SubscriptionStatus,
} from './billing.ts'

/** Raised by `grant` when no row has the session, for example after a deletion of the account. */
export class UnknownSession extends Error {
  constructor() {
    super('unknown_session')
  }
}

/** Raised by `BillingStore` when the subscription or the invoice belongs to another user. */
export class WrongOwner extends Error {
  constructor() {
    super('wrong_owner')
  }
}

export interface SubscriptionSync {
  owner: string
  subscription: string
  plan: 'starter' | 'pro'
  status: SubscriptionStatus
  periodEnd: Date
  cancelAtPeriodEnd: boolean
  /** Just before the read of the state from the provider. */
  syncedAt: Date
}

export interface InvoiceGrant {
  owner: string
  invoice: string
  credits: number
  expires: Date
}

/** What the subscription events need from Supabase. */
export interface BillingStore {
  /** The user whose garage has this Stripe customer, or null. */
  userOfCustomer(customer: string): Promise<string | null>
  /** Stores the state unless a later one is stored. Throws `WrongOwner`. */
  syncSubscription(sync: SubscriptionSync): Promise<void>
  /** Grants the credits once per invoice. Throws `WrongOwner`. */
  grantInvoice(grant: InvoiceGrant): Promise<void>
  /** The newer of two non-ended subscriptions of the user, or null when there is at most one. */
  newerDuplicate(owner: string): Promise<string | null>
}

/** The subscription events: the provider, null when payments are not configured, and the store. */
export interface Billing {
  payments: SubscriptionPayments | null
  store: BillingStore
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The user of the row of this Checkout session, or null when there is none. */
  ownerOf(sessionId: string): Promise<string | null>
  /** The offer of the row of this Checkout session, or null when there is none. */
  offerOf(sessionId: string): Promise<Offer | null>
  /** Grants the credits of the row once, in one transaction, and completes it. Throws `UnknownSession`. */
  grant(sessionId: string): Promise<void>
  /** Moves the row, only if it is still `open`. */
  close(sessionId: string, status: 'complete' | 'expired' | 'failed'): Promise<void>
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
/** A subscription session: the status of its row, and nothing else. */
const SUBSCRIPTION_CLOSES: Readonly<Record<string, 'complete' | 'expired'>> = {
  'checkout.session.completed': 'complete',
  'checkout.session.expired': 'expired',
}

const SUBSCRIPTION_EVENTS: readonly string[] = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
]

const STATUS = {
  bad_signature: 400,
  method_not_allowed: 405,
  body_too_large: 413,
  unexpected: 500,
  // The catalogue or the pinned version must change: Stripe retries until a human fixes it.
  api_version_mismatch: 500,
  unknown_price: 500,
  payments_unavailable: 503,
  webhook_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

/** Why an event is ignored: logged, never answered. */
type IgnoredCode =
  | 'invalid_event'
  | 'invoice_mismatch'
  | 'livemode_mismatch'
  | 'other_event'
  | 'other_invoice'
  | 'other_mode'
  | 'unknown_customer'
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

/** The envelope of an event: https://docs.stripe.com/api/events/object, checked 2026-12-16. */
interface StripeEvent {
  type: string
  livemode: boolean
  apiVersion: unknown
  object: Record<string, unknown>
}

function readEvent(body: string): StripeEvent | null {
  let event: unknown
  try {
    event = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof event !== 'object' || event === null) return null
  const { id, type, livemode, api_version, data } = event as Record<string, unknown>
  if (typeof id !== 'string' || typeof type !== 'string' || typeof livemode !== 'boolean') {
    return null
  }
  const object = (data as { object?: unknown } | null | undefined)?.object
  if (typeof object !== 'object' || object === null || Array.isArray(object)) return null
  return { type, livemode, apiVersion: api_version, object: object as Record<string, unknown> }
}

/** A Checkout session: the fields that the function reads, and nothing else. */
function readSession(object: Record<string, unknown>) {
  if (typeof object.id !== 'string') return null
  return {
    id: object.id,
    mode: object.mode,
    paymentStatus: object.payment_status,
    clientReferenceId: object.client_reference_id,
  }
}

async function handleCheckout(event: StripeEvent, store: Store): Promise<Response> {
  const grants = GRANTS.includes(event.type)
  const closes = CLOSES[event.type]
  const session = readSession(event.object)
  if (!session) return ignore('invalid_event')
  const subscription = session.mode === 'subscription'
  if (session.mode !== 'payment' && !subscription) return ignore('other_mode')

  // The row of the server decides who is credited; the event must name the same user.
  const owner = await store.ownerOf(session.id)
  if (!owner) return ignore('unknown_session')
  if (session.clientReferenceId !== owner) return ignore('wrong_user')
  // The row also decides the mode: only Discovery is a payment.
  const offer = await store.offerOf(session.id)
  if ((offer === 'discovery') === subscription) return ignore('other_mode')

  if (subscription) {
    // Never a grant: the credits of a subscription come from `invoice.paid`.
    const status = SUBSCRIPTION_CLOSES[event.type]
    if (!status) return ignore('other_event')
    await store.close(session.id, status)
  } else if (closes) {
    await store.close(session.id, closes)
  } else if (
    grants &&
    (event.type !== 'checkout.session.completed' || session.paymentStatus === 'paid')
  ) {
    // A completed session not yet paid waits for `async_payment_succeeded`.
    await store.grant(session.id)
  }
  return json({ received: true }, 200)
}

/**
 * Two subscriptions paid anyway, for example two Checkouts completed in parallel: the newer one is
 * cancelled at once, and its state stored. A failure throws, so Stripe delivers the event again; the
 * idempotency key of the cancellation makes the retry safe.
 */
async function cancelDuplicate(
  owner: string,
  customer: string,
  { payments, store }: { payments: SubscriptionPayments; store: BillingStore },
) {
  const duplicate = await store.newerDuplicate(owner)
  if (!duplicate) return
  const syncedAt = new Date()
  const canceled = readSubscription(
    await payments.cancelSubscription(duplicate),
    duplicate,
    customer,
  )
  log('duplicate_subscription', 200)
  // Otherwise `customer.subscription.deleted` stores it.
  if (canceled && canceled !== 'unknown_price') {
    await store.syncSubscription({ owner, subscription: duplicate, syncedAt, ...canceled })
  }
}

/** A `customer.subscription.*` or `invoice.paid` event. The user is the one of the customer. */
async function handleBilling(event: StripeEvent, billing: Billing | undefined): Promise<Response> {
  const invoice = event.type === 'invoice.paid'
  const ids = readIds(event.object, invoice ? 'invoice' : 'subscription')
  if (!ids) return ignore('invalid_event')
  // The field paths of this file are the ones of the pinned version.
  if (event.apiVersion !== STRIPE_VERSION) return fail('api_version_mismatch')
  if (!billing?.payments) return fail('payments_unavailable')
  const { payments, store } = billing
  if (invoice && !grantsCredits(event.object)) return ignore('other_invoice')

  // Never the metadata, which anyone with the Stripe dashboard may change.
  const owner = await store.userOfCustomer(ids.customer)
  if (!owner) return ignore('unknown_customer')

  if (invoice) {
    const grant = readInvoiceGrant(event.object, await payments.plans())
    if (grant === 'unknown_price') return fail('unknown_price')
    if (grant === 'invoice_mismatch') return ignore('invoice_mismatch')
    if (!grant) return ignore('invalid_event')
    await store.grantInvoice({ owner, invoice: ids.id, ...grant })
  } else {
    // Stripe may deliver the events out of order: the state is read again, and the time of the read
    // decides which state is the latest one.
    const syncedAt = new Date()
    const current = await payments.currentSubscription(ids.id, event.object)
    const state = readSubscription(current, ids.id, ids.customer)
    if (state === 'unknown_price') return fail('unknown_price')
    if (!state) return ignore('invalid_event')
    await store.syncSubscription({ owner, subscription: ids.id, syncedAt, ...state })
    await cancelDuplicate(owner, ids.customer, { payments, store })
  }
  return json({ received: true }, 200)
}

/** `now` is in milliseconds. */
export async function handleWebhook(
  request: Request,
  store: Store,
  get: (name: string) => string | undefined,
  now: number,
  billing?: Billing,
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
    if (GRANTS.includes(event.type) || CLOSES[event.type]) return await handleCheckout(event, store)
    if (event.type === 'invoice.paid' || SUBSCRIPTION_EVENTS.includes(event.type)) {
      return await handleBilling(event, billing)
    }
    return ignore('other_event')
  } catch (error) {
    // The account was deleted in the meantime: its row went with it.
    if (error instanceof UnknownSession) return ignore('unknown_session')
    // The subscription or the invoice is already another user's: a retry would not change it.
    if (error instanceof WrongOwner) return ignore('wrong_user')
    // The error may name the user or the session: it is not logged.
    return fail('unexpected')
  }
}
