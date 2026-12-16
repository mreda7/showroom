// The payments of the offers: Stripe, or a simulation on the local stack. Prices are never in the code:
// they are read from Stripe by `lookup_key`, with the credits they buy in `metadata.credits`.

import {
  createStripe,
  keyMode,
  successUrl,
  type Offer,
  type SessionInput,
  type StripeApi,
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
  /** The checked price of the offer. */
  price(offer: Offer): Promise<CatalogueEntry>
  createCustomer(userId: string): Promise<string>
  createSession(request: SessionRequest): Promise<Session>
  findSession(id: string): Promise<FoundSession>
}

const MAX_CREDITS = 1000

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

export function createPayments(api: StripeApi): Payments {
  return {
    async price(offer) {
      const prices = await api.listPrices([offer])
      const entry = checkPrice(
        offer,
        prices.find(({ lookup_key }) => lookup_key === offer),
      )
      if (!entry) throw new Error('invalid_price')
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
}))

/** No network: the local stack and the tests. */
export const simulatedStripe: StripeApi = {
  async listPrices(lookupKeys) {
    return SIMULATED_PRICES.filter(({ lookup_key }) => lookupKeys.includes(lookup_key ?? ''))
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

/**
 * The provider of the environment, or null when payments are not configured. `PAYMENT_PROVIDER=simulated`
 * is set on the local stack only. Otherwise, `STRIPE_SECRET_KEY` must be in the mode of `STRIPE_MODE`,
 * so that a test key never serves production, nor a live key a preview.
 */
export function choosePayments(get: (name: string) => string | undefined): Payments | null {
  const provider = get('PAYMENT_PROVIDER')
  if (provider === 'simulated') return createPayments(simulatedStripe)
  if (provider) return null
  const key = get('STRIPE_SECRET_KEY')
  const mode = get('STRIPE_MODE')
  if (!key || (mode !== 'test' && mode !== 'live') || keyMode(key) !== mode) return null
  return createPayments(createStripe(key))
}
