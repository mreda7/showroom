// A small Stripe client over `fetch`: form-encoded requests, a pinned API version, and idempotency keys
// on creations. Only the calls of Checkout, the webhook, the portal and the account deletion are here.
//
// Parameter names checked on 2026-12-16 against the API reference:
// - version and form encoding: https://docs.stripe.com/api/checkout/sessions/create (`Stripe-Version`);
// - Checkout session: https://docs.stripe.com/api/checkout/sessions/create (`mode`, `customer`,
//   `line_items[][price|quantity]`, `client_reference_id`, `metadata`, `locale`,
//   `invoice_creation[enabled]`, `automatic_tax[enabled]`, `billing_address_collection`,
//   `tax_id_collection[enabled]`, `customer_update[name|address]`, `success_url`, `cancel_url`,
//   `subscription_data[metadata]`, `allow_promotion_codes`; `invoice_creation` is for `mode=payment` only);
//   https://docs.stripe.com/api/checkout/sessions/retrieve (`status`, `url`, `expires_at`);
//   https://docs.stripe.com/api/checkout/sessions/expire (`POST …/expire`: only an open session);
// - customer: https://docs.stripe.com/api/customers/create (`metadata`);
// - prices: https://docs.stripe.com/api/prices/list (`lookup_keys[]`, `active`; `type`, `currency`,
//   `tax_behavior`, `recurring[interval]`);
// - subscription: https://docs.stripe.com/api/subscriptions/retrieve,
//   https://docs.stripe.com/api/subscriptions/list (`customer`, `status=all`, `limit`),
//   https://docs.stripe.com/api/subscriptions/cancel (`DELETE`: the cancellation takes effect at once);
// - customer portal: https://docs.stripe.com/api/customer_portal/sessions/create (`customer`,
//   `return_url`, `configuration`; the answer holds `url`).

const API = 'https://api.stripe.com/v1'
export const STRIPE_VERSION = '2026-11-18.endive'
const TIMEOUT_MS = 10_000

export type Offer = 'discovery' | 'starter' | 'pro'

export interface StripePrice {
  id: string
  active: boolean
  currency: string
  type: 'one_time' | 'recurring'
  lookup_key: string | null
  /** In cents. */
  unit_amount: number | null
  /** `inclusive`, `exclusive` or `unspecified`: anything but `inclusive` counts as exclusive. */
  tax_behavior?: string | null
  metadata: Record<string, string>
  /** Null for a one-time Price. */
  recurring?: { interval: string } | null
}

export interface StripeSession {
  id: string
  url: string | null
  status: 'open' | 'complete' | 'expired' | null
  /** Seconds since the epoch. */
  expires_at: number
}

/** What a Checkout session is made of. Never an amount: the price sets it. */
export interface SessionInput {
  offer: Offer
  price: string
  customer: string
  userId: string
  /** The row of `checkout_sessions`: the idempotency key of the creation. */
  checkoutId: string
  /** An origin of `APP_ORIGINS`, for the return URLs. */
  origin: string
}

/** A subscription of a list: the fields that Checkout reads. */
export interface ListedSubscription {
  id: string
  status: string
}

/** The calls that the payments make: Stripe, or the simulation of the local stack. */
export interface StripeApi {
  listPrices(lookupKeys: string[]): Promise<StripePrice[]>
  /** The last `limit` subscriptions of the customer (10 by default), whatever their status. */
  listSubscriptions(customer: string, limit?: number): Promise<ListedSubscription[]>
  createCustomer(userId: string): Promise<string>
  createSession(input: SessionInput): Promise<StripeSession>
  retrieveSession(id: string): Promise<StripeSession>
}

type Params = Record<string, string>

/** The page where Stripe sends the user after payment. */
export const successUrl = (origin: string) => `${origin}/paiement?session_id={CHECKOUT_SESSION_ID}`

/**
 * The form parameters of a Checkout session, read field by field: nothing else passes. Discovery is a
 * payment; Starter and Pro are subscriptions, whose invoices Stripe creates itself.
 */
export function sessionParams(input: SessionInput): Params {
  const mode: Params =
    input.offer === 'discovery'
      ? { mode: 'payment', 'invoice_creation[enabled]': 'true' }
      : {
          mode: 'subscription',
          'subscription_data[metadata][user_id]': input.userId,
          // No coupon: the webhook expects the amount of the catalogue on each invoice.
          allow_promotion_codes: 'false',
        }
  return {
    ...mode,
    customer: input.customer,
    'line_items[0][price]': input.price,
    'line_items[0][quantity]': '1',
    client_reference_id: input.userId,
    'metadata[offer]': input.offer,
    'metadata[user_id]': input.userId,
    'metadata[checkout_id]': input.checkoutId,
    locale: 'fr',
    'automatic_tax[enabled]': 'true',
    billing_address_collection: 'required',
    'tax_id_collection[enabled]': 'true',
    // Stripe needs both with an existing customer: the name and VAT number go on the invoice.
    'customer_update[name]': 'auto',
    'customer_update[address]': 'auto',
    success_url: successUrl(input.origin),
    cancel_url: `${input.origin}/offres?paiement=annule`,
  }
}

/** The real API also reads subscriptions again, for the webhook. */
export interface StripeClient extends StripeApi {
  /** The subscription as Stripe holds it now: its fields are checked by the caller. */
  retrieveSubscription(id: string): Promise<unknown>
  /**
   * Cancels the subscription at once, and returns it: its fields are checked by the caller. The reason
   * prefixes the idempotency key.
   */
  cancelSubscription(id: string, reason?: CancelReason): Promise<unknown>
  /** Expires an open Checkout session. Stripe refuses a session that is not open. */
  expireSession(id: string): Promise<void>
  /** A customer portal session, with the portal configuration of the dashboard: its URL. */
  createPortalSession(input: PortalInput): Promise<string>
}

/** Why a subscription is cancelled: a second one of the user, or the deletion of the account. */
export type CancelReason = 'duplicate' | 'delete-account'

export interface PortalInput {
  customer: string
  returnUrl: string
  /** The ID of a portal configuration (`bpc_…`). */
  configuration: string
}

/** Throws an `Error` whose message is `stripe_status_<code>`: never the body, which may hold data. */
export function createStripe(key: string): StripeClient {
  async function call<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: URLSearchParams,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      'Stripe-Version': STRIPE_VERSION,
    }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    const query = method === 'GET' && params.size > 0 ? `?${params}` : ''
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded'
    const response = await fetch(`${API}${path}${query}`, {
      method,
      headers,
      body: method === 'POST' ? params.toString() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`stripe_status_${response.status}`)
    }
    return (await response.json()) as T
  }

  return {
    async listPrices(lookupKeys) {
      const params = new URLSearchParams({ active: 'true' })
      for (const lookupKey of lookupKeys) params.append('lookup_keys[]', lookupKey)
      const { data } = await call<{ data: StripePrice[] }>('GET', '/prices', params)
      return data
    },
    async listSubscriptions(customer, limit = 10) {
      const params = new URLSearchParams({ customer, status: 'all', limit: String(limit) })
      const { data } = await call<{ data: unknown }>('GET', '/subscriptions', params)
      if (!Array.isArray(data)) throw new Error('invalid_subscriptions')
      return data.map((item: unknown) => {
        const { id, status } = (item ?? {}) as Record<string, unknown>
        if (typeof id !== 'string' || typeof status !== 'string') {
          throw new Error('invalid_subscriptions')
        }
        return { id, status }
      })
    },
    async createCustomer(userId) {
      const params = new URLSearchParams({ 'metadata[user_id]': userId })
      const { id } = await call<{ id: string }>('POST', '/customers', params, `customer:${userId}`)
      return id
    },
    async createSession(input) {
      const params = new URLSearchParams(sessionParams(input))
      return await call<StripeSession>(
        'POST',
        '/checkout/sessions',
        params,
        `checkout:${input.checkoutId}`,
      )
    },
    async retrieveSession(id) {
      const path = `/checkout/sessions/${encodeURIComponent(id)}`
      return await call<StripeSession>('GET', path, new URLSearchParams())
    },
    async retrieveSubscription(id) {
      const path = `/subscriptions/${encodeURIComponent(id)}`
      return await call<unknown>('GET', path, new URLSearchParams())
    },
    async cancelSubscription(id, reason = 'duplicate') {
      const path = `/subscriptions/${encodeURIComponent(id)}`
      return await call<unknown>('DELETE', path, new URLSearchParams(), `${reason}:${id}`)
    },
    async expireSession(id) {
      const path = `/checkout/sessions/${encodeURIComponent(id)}/expire`
      await call<unknown>('POST', path, new URLSearchParams())
    },
    async createPortalSession({ customer, returnUrl, configuration }) {
      const params = new URLSearchParams({ customer, return_url: returnUrl, configuration })
      const { url } = await call<{ url?: unknown }>('POST', '/billing_portal/sessions', params)
      if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('invalid_portal')
      return url
    },
  }
}

/** The mode of a secret or restricted key, from its prefix. */
export function keyMode(key: string): 'test' | 'live' | null {
  if (/^(sk|rk)_test_/.test(key)) return 'test'
  if (/^(sk|rk)_live_/.test(key)) return 'live'
  return null
}
