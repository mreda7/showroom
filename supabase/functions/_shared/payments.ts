// The payments of the offers: Stripe, or a simulation on the local stack. Prices are never in the code:
// they are read from Stripe by `lookup_key`, with the credits they buy in `metadata.credits`.

import {
  createStripe,
  keyMode,
  successUrl,
  type Offer,
  type SessionInput,
  type StripeApi,
  type StripeClient,
  type StripePrice,
} from './stripe.ts'

export type { Offer } from './stripe.ts'
export type SessionRequest = SessionInput

export interface CatalogueEntry {
  /** The ID of the Stripe Price. */
  price: string
  credits: number
}

export interface Session {
  id: string
  url: string
  expiresAt: Date
}

export interface FoundSession {
  status: 'open' | 'complete' | 'expired'
  url: string | null
}

/** Every method throws when the provider fails or answers outside the contract. */
export interface Payments {
  /**
   * The checked price of the offer, or null when the catalogue does not sell it: no Price of the offer,
   * or a plan whose Price is not monthly.
   */
  price(offer: Offer): Promise<CatalogueEntry | null>
  createCustomer(userId: string): Promise<string>
  createSession(request: SessionRequest): Promise<Session>
  findSession(id: string): Promise<FoundSession>
  /** Whether the customer has a non-ended subscription in the provider. */
  hasSubscription(customer: string): Promise<boolean>
}

export type Plan = 'starter' | 'pro'

/** The catalogue Price of a plan, and what one paid invoice of it must hold. */
export interface PlanPrice extends CatalogueEntry {
  plan: Plan
  currency: 'eur'
  /** In cents, VAT included as the tax behavior of the Price says: the `amount_paid` of an invoice. */
  amountPaid: number
}

/** What the webhook needs from the provider for the subscription events. Every method may throw. */
export interface SubscriptionPayments {
  /** The checked Prices of the plans; a plan whose Price is outside the contract is left out. */
  plans(): Promise<PlanPrice[]>
  /**
   * The subscription as the provider holds it now (Stripe: `GET /v1/subscriptions/{id}`). The simulated
   * provider has no state: it answers `delivered`, the object of the event.
   */
  currentSubscription(id: string, delivered: unknown): Promise<unknown>
  /**
   * Cancels the subscription at once (Stripe: `DELETE /v1/subscriptions/{id}`), and returns it as the
   * provider holds it then. The simulated provider has no subscription: it answers null.
   */
  cancelSubscription(id: string): Promise<unknown>
}

/** What the deletion of an account needs from the provider. */
export interface CustomerPayments {
  /**
   * Cancels at once every non-ended subscription of the customer, then expires these Checkout
   * sessions. The customer and its invoices stay, for the accounts. Safe to repeat. Throws when the
   * provider fails.
   */
  closeCustomer(customer: string, sessions: string[]): Promise<void>
}

const MAX_CREDITS = 1000
/** More subscriptions than a customer may have: one non-ended at most, and the ended ones. */
const MAX_LISTED_SUBSCRIPTIONS = 100
const PLANS: readonly Plan[] = ['starter', 'pro']

/** The Stripe statuses of a subscription that has not ended: one per user at most. */
export const NON_ENDED: readonly string[] = [
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'paused',
]

/**
 * The French standard VAT rate: article 278 of the French tax code (Code général des impôts), on
 * Légifrance, "Le taux normal de la taxe sur la valeur ajoutée est fixé à 20 %", in force since
 * 2014-01-01. Checked 2026-12-16 against that text, not on the site: the VAT advice confirms it.
 */
export const FRANCE_VAT_RATE = 0.2

/** `numerator / denominator` rounded half-up, for non-negative integers: no floating point error. */
const divideHalfUp = (numerator: number, denominator: number) =>
  Math.floor((2 * numerator + denominator) / (2 * denominator))

/** The amounts in cents. The rate goes through basis points, so the arithmetic stays exact. */
export function vatAmounts(
  unitAmount: number,
  taxBehavior: StripePrice['tax_behavior'],
): { amountExclVat: number; amountInclVat: number } {
  const base = 10_000
  const withVat = base + Math.round(FRANCE_VAT_RATE * base)
  if (taxBehavior === 'inclusive') {
    return {
      amountExclVat: divideHalfUp(unitAmount * base, withVat),
      amountInclVat: unitAmount,
    }
  }
  return { amountExclVat: unitAmount, amountInclVat: divideHalfUp(unitAmount * withVat, base) }
}

/** The catalogue entry of a price, or null when it is not one this offer may sell. */
export function checkPrice(offer: Offer, price: StripePrice | undefined): CatalogueEntry | null {
  if (!price || !price.active || price.lookup_key !== offer || price.currency !== 'eur') return null
  if (price.type !== (offer === 'discovery' ? 'one_time' : 'recurring')) return null
  const raw = price.metadata.credits ?? ''
  if (!/^\d{1,4}$/.test(raw)) return null
  const credits = Number(raw)
  if (credits < 1 || credits > MAX_CREDITS) return null
  return { price: price.id, credits }
}

/** Whether a plan's Price bills every month: the only period that the plans sell. */
export const isMonthly = (price: StripePrice) => price.recurring?.interval === 'month'

export function createPayments(api: StripeApi): Payments {
  return {
    async price(offer) {
      const prices = await api.listPrices([offer])
      const price = prices.find(({ lookup_key }) => lookup_key === offer)
      if (!price) return null
      const entry = checkPrice(offer, price)
      if (!entry) throw new Error('invalid_price')
      if (offer !== 'discovery' && !isMonthly(price)) return null
      return entry
    },
    createCustomer: (userId) => api.createCustomer(userId),
    async createSession(request) {
      const session = await api.createSession(request)
      if (session.status !== 'open' || !session.url) throw new Error('invalid_session')
      return { id: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000) }
    },
    async findSession(id) {
      const { status, url } = await api.retrieveSession(id)
      if (status !== 'open' && status !== 'complete' && status !== 'expired') {
        throw new Error('invalid_session')
      }
      return { status, url }
    },
    async hasSubscription(customer) {
      const subscriptions = await api.listSubscriptions(customer)
      return subscriptions.some(({ status }) => NON_ENDED.includes(status))
    },
  }
}

function createSubscriptionPayments(
  api: StripeApi,
  current: SubscriptionPayments['currentSubscription'],
  cancel: SubscriptionPayments['cancelSubscription'],
): SubscriptionPayments {
  return {
    async plans() {
      const prices = await api.listPrices([...PLANS])
      return PLANS.flatMap((plan) => {
        const price = prices.find(({ lookup_key }) => lookup_key === plan)
        const entry = checkPrice(plan, price)
        const amount = price?.unit_amount
        if (!entry || typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) {
          return []
        }
        const amountPaid = vatAmounts(amount, price?.tax_behavior).amountInclVat
        return [{ ...entry, plan, currency: 'eur' as const, amountPaid }]
      })
    },
    currentSubscription: current,
    cancelSubscription: cancel,
  }
}

const isStripeStatus = (error: unknown, status: number) =>
  error instanceof Error && error.message === `stripe_status_${status}`

export function createCustomerPayments(stripe: StripeClient): CustomerPayments {
  return {
    async closeCustomer(customer, sessions) {
      const subscriptions = await stripe.listSubscriptions(customer, MAX_LISTED_SUBSCRIPTIONS)
      for (const { id, status } of subscriptions) {
        if (!NON_ENDED.includes(status)) continue
        try {
          await stripe.cancelSubscription(id, 'delete-account')
        } catch (error) {
          // `resource_missing`: the subscription is already gone.
          if (!isStripeStatus(error, 404)) throw error
        }
      }
      for (const id of sessions) {
        try {
          await stripe.expireSession(id)
        } catch (error) {
          // Stripe refuses a session that is not open: one already expired or complete is done.
          const { status } = await stripe.retrieveSession(id)
          if (status === 'open') throw error
        }
      }
    },
  }
}

const hex = (uuid: string) => uuid.replaceAll('-', '')

/** Sessions of this worker. One that is not here any more counts as expired. */
const simulatedSessions = new Map<string, { url: string; expires_at: number }>()

/** A fictitious catalogue: the amounts are obviously not real ones. */
const SIMULATED_PRICES: StripePrice[] = [
  ['discovery', 'one_time', '10', 111],
  ['starter', 'recurring', '30', 222],
  ['pro', 'recurring', '100', 333],
].map(([lookupKey, type, credits, amount]) => ({
  id: `price_sim_${lookupKey}`,
  active: true,
  currency: 'eur',
  type: type as StripePrice['type'],
  lookup_key: lookupKey as string,
  unit_amount: amount as number,
  metadata: { credits: credits as string },
  recurring: type === 'recurring' ? { interval: 'month' } : null,
}))

/** No network: the local stack and the tests. */
export const simulatedStripe: StripeApi = {
  async listPrices(lookupKeys) {
    return SIMULATED_PRICES.filter(({ lookup_key }) => lookupKeys.includes(lookup_key ?? ''))
  },
  // No state: the subscriptions table of the database is the only check.
  async listSubscriptions() {
    return []
  },
  async createCustomer(userId) {
    return `cus_sim_${hex(userId)}`
  },
  async createSession(input) {
    const id = `cs_sim_${hex(crypto.randomUUID())}`
    const session = {
      url: successUrl(input.origin).replace('{CHECKOUT_SESSION_ID}', id),
      expires_at: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
    }
    simulatedSessions.set(id, session)
    return { id, status: 'open', ...session }
  },
  async retrieveSession(id) {
    const session = simulatedSessions.get(id)
    return session
      ? { id, status: 'open', ...session }
      : { id, status: 'expired', url: null, expires_at: 0 }
  },
}

/** The closings of the simulated provider, in order: it has no subscription, and no network. */
export const simulatedClosings: { customer: string; sessions: string[] }[] = []

const simulatedCustomerPayments: CustomerPayments = {
  async closeCustomer(customer, sessions) {
    simulatedClosings.push({ customer, sessions: [...sessions] })
    for (const id of sessions) simulatedSessions.delete(id)
  },
}

/** The customer portal, where a user manages the card, the invoices and the cancellation. */
export interface Portal {
  /** The URL of a new portal session of the customer. Throws when the provider fails. */
  open(customer: string, returnUrl: string): Promise<string>
}

/**
 * The portal of the environment, or null when payments are not configured: see `chooseStripe`. Stripe
 * also needs `STRIPE_PORTAL_CONFIGURATION`, the portal configuration made in the dashboard: the default
 * one may allow plan changes. The simulated portal goes back to the application at once.
 */
export function choosePortal(get: (name: string) => string | undefined): Portal | null {
  const stripe = chooseStripe(get)
  if (!stripe) return null
  if (stripe === 'simulated') {
    return { open: async (_customer, returnUrl) => `${returnUrl}?portail=simule` }
  }
  const configuration = get('STRIPE_PORTAL_CONFIGURATION')
  if (!configuration || !/^bpc_[A-Za-z0-9_]+$/.test(configuration)) return null
  return {
    open: (customer, returnUrl) =>
      stripe.createPortalSession({ customer, returnUrl, configuration }),
  }
}

/**
 * The Stripe client of the environment, `simulated`, or null when payments are not configured.
 * `PAYMENT_PROVIDER=simulated` is set on the local stack only, without `STRIPE_MODE`: a hosted project
 * has `STRIPE_MODE`, so it can never run simulated. Otherwise, `STRIPE_SECRET_KEY` must be in
 * the mode of `STRIPE_MODE`, so that a test key never serves production, nor a live key a preview.
 */
function chooseStripe(
  get: (name: string) => string | undefined,
): StripeClient | 'simulated' | null {
  const provider = get('PAYMENT_PROVIDER')
  if (provider === 'simulated') return get('STRIPE_MODE') ? null : 'simulated'
  if (provider) return null
  const key = get('STRIPE_SECRET_KEY')
  const mode = get('STRIPE_MODE')
  if (!key || (mode !== 'test' && mode !== 'live') || keyMode(key) !== mode) return null
  return createStripe(key)
}

/** The provider of the environment, or null when payments are not configured: see `chooseStripe`. */
export function choosePayments(get: (name: string) => string | undefined): Payments | null {
  const stripe = chooseStripe(get)
  if (!stripe) return null
  return createPayments(stripe === 'simulated' ? simulatedStripe : stripe)
}

/** The provider of the subscription events, or null when payments are not configured. */
export function chooseSubscriptionPayments(
  get: (name: string) => string | undefined,
): SubscriptionPayments | null {
  const stripe = chooseStripe(get)
  if (!stripe) return null
  if (stripe === 'simulated') {
    return createSubscriptionPayments(
      simulatedStripe,
      async (_id, delivered) => delivered,
      async () => null,
    )
  }
  return createSubscriptionPayments(
    stripe,
    (id) => stripe.retrieveSubscription(id),
    (id) => stripe.cancelSubscription(id),
  )
}

/** The provider of the account deletion, or null when payments are not configured. */
export function chooseCustomerPayments(
  get: (name: string) => string | undefined,
): CustomerPayments | null {
  const stripe = chooseStripe(get)
  if (!stripe) return null
  return stripe === 'simulated' ? simulatedCustomerPayments : createCustomerPayments(stripe)
}
