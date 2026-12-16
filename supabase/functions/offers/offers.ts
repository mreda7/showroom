// Lists the offers with their prices, read from Stripe: the repository holds no price. Each Price is
// checked by the catalogue of `_shared/payments.ts`, then its amount is shown excl. and incl. VAT.

import { checkPrice, type Offer } from '../_shared/payments.ts'
import type { StripePrice } from '../_shared/stripe.ts'

/** A Stripe Price with the fields that only this function reads. */
export interface ListedPrice extends StripePrice {
  /** `inclusive`, `exclusive` or `unspecified`: anything but `inclusive` counts as exclusive. */
  tax_behavior?: string | null
  recurring?: { interval: string } | null
}

/** The Prices of the provider. Throws when the provider fails. */
export interface Prices {
  list(lookupKeys: Offer[]): Promise<ListedPrice[]>
}

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** Whether the user has a `complete` Discovery Checkout. */
  discoveryBought(userId: string): Promise<boolean>
}

/**
 * The French standard VAT rate: article 278 of the French tax code (Code général des impôts), on
 * Légifrance, "Le taux normal de la taxe sur la valeur ajoutée est fixé à 20 %", in force since
 * 2014-01-01. Checked 2026-12-16 against that text, not on the site: the VAT advice confirms it.
 */
export const FRANCE_VAT_RATE = 0.2

const OFFERS: readonly Offer[] = ['discovery', 'starter', 'pro']
/** Subscriptions open with M4-US2. */
const SUBSCRIPTIONS_OPEN = false
const INTERVALS: readonly string[] = ['month', 'year']
/** Every provider call is cut here, whatever the provider does. */
const PROVIDER_TIMEOUT_MS = 10_000

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Cache-Control': 'no-store',
}

const STATUS = {
  unauthorized: 401,
  method_not_allowed: 405,
  unexpected: 500,
  payments_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

export interface OfferView {
  id: Offer
  kind: 'pack' | 'subscription'
  credits: number
  interval: 'month' | 'year' | null
  amountExclVat: number
  amountInclVat: number
  currency: 'eur'
  available: boolean
}

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, Stripe object or Stripe message. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

/** A provider error or a Price outside the contract, kept apart from the errors of the store. */
class Unavailable extends Error {}

async function listPrices(prices: Prices): Promise<ListedPrice[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Unavailable()), PROVIDER_TIMEOUT_MS)
  })
  try {
    return await Promise.race([prices.list([...OFFERS]), timeout])
  } catch {
    throw new Unavailable()
  } finally {
    clearTimeout(timer)
  }
}

/** `numerator / denominator` rounded half-up, for non-negative integers: no floating point error. */
const divideHalfUp = (numerator: number, denominator: number) =>
  Math.floor((2 * numerator + denominator) / (2 * denominator))

/** The amounts in cents. The rate goes through basis points, so the arithmetic stays exact. */
export function vatAmounts(
  unitAmount: number,
  taxBehavior: ListedPrice['tax_behavior'],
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

/** The view of an offer, or `Unavailable` when its Price is missing or outside the contract. */
function view(offer: Offer, listed: ListedPrice[], bought: boolean): OfferView {
  const price = listed.find(({ lookup_key }) => lookup_key === offer)
  const entry = checkPrice(offer, price)
  const amount = price?.unit_amount
  if (!price || !entry || typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
    throw new Unavailable()
  }
  if (amount < 0) throw new Unavailable()
  const pack = offer === 'discovery'
  const interval = pack ? null : (price.recurring?.interval ?? '')
  if (interval !== null && !INTERVALS.includes(interval)) throw new Unavailable()
  return {
    id: offer,
    kind: pack ? 'pack' : 'subscription',
    credits: entry.credits,
    interval: interval as OfferView['interval'],
    ...vatAmounts(amount, price.tax_behavior),
    currency: 'eur',
    available: pack ? !bought : SUBSCRIPTIONS_OPEN,
  }
}

export async function handleOffers(
  request: Request,
  store: Store,
  prices: Prices | null,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS })
  if (request.method !== 'GET') return fail('method_not_allowed')

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized')
    if (!prices) return fail('payments_unavailable')

    const listed = await listPrices(prices)
    const bought = await store.discoveryBought(userId)
    return json({ offers: OFFERS.map((offer) => view(offer, listed, bought)) }, 200)
  } catch (error) {
    if (error instanceof Unavailable) return fail('payments_unavailable')
    // The error may name the user: it is not logged.
    return fail('unexpected')
  }
}
