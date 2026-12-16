import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

/** The offers, in the order of the screen. */
export const OFFER_IDS = ['discovery', 'starter', 'pro'] as const

export type OfferId = (typeof OFFER_IDS)[number]

/**
 * An offer as the function `offers` gives it. The amounts are in cents, read from Stripe. Credits and
 * amounts are null only for an unavailable plan that has no Price in the catalogue.
 */
export interface Offer {
  id: OfferId
  kind: 'pack' | 'subscription'
  credits: number | null
  interval: 'month' | 'year' | null
  amountExclVat: number | null
  amountInclVat: number | null
  available: boolean
}

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function parseOffer(value: unknown): Offer | null {
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  const { id, kind, credits, interval, amountExclVat, amountInclVat, available } = row
  if (!OFFER_IDS.includes(id as OfferId)) return null
  if (kind !== 'pack' && kind !== 'subscription') return null
  if (interval !== null && interval !== 'month' && interval !== 'year') return null
  if (row.currency !== 'eur' || typeof available !== 'boolean') return null
  const isUnpriced = credits === null && amountExclVat === null && amountInclVat === null
  const isPriced = isAmount(credits) && isAmount(amountExclVat) && isAmount(amountInclVat)
  if (!isPriced && !(isUnpriced && interval === null && !available)) return null
  return {
    id: id as OfferId,
    kind,
    credits: credits as number | null,
    interval,
    amountExclVat: amountExclVat as number | null,
    amountInclVat: amountInclVat as number | null,
    available,
  }
}

/** Called with the status and the code of a refused read: never an amount. */
export type OnRefused = (detail: string) => void

/**
 * The offers of the signed-in user, in the order of `OFFER_IDS`. `unreadable` for any failure; only
 * an answer of the function is told to `onRefused`.
 */
export async function readOffers(
  client: SupabaseClient,
  onRefused?: OnRefused,
): Promise<Offer[] | 'unreadable'> {
  const { data, error } = await client.functions.invoke<{ offers?: unknown }>('offers', {
    method: 'GET',
  })
  if (error instanceof FunctionsFetchError) return 'unreadable'
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    const code = await response
      .json()
      .then((answer: unknown) => (answer as { error?: unknown } | null)?.error)
      .catch(() => undefined)
    const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)
    onRefused?.(`${String(response.status)}${known ? ` ${code}` : ''}`)
    return 'unreadable'
  }
  if (error || !Array.isArray(data?.offers)) {
    onRefused?.('without offers')
    return 'unreadable'
  }
  const offers = data.offers.map(parseOffer)
  if (offers.some((offer) => offer === null)) {
    onRefused?.('invalid offer')
    return 'unreadable'
  }
  return (offers as Offer[]).sort((a, b) => OFFER_IDS.indexOf(a.id) - OFFER_IDS.indexOf(b.id))
}
