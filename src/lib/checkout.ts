import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import { reportError } from '@/lib/monitoring'
import type { OfferId } from '@/lib/offers'

/** The refusals of `checkout` that the user can act on. */
export const CHECKOUT_REFUSALS = [
  'already_bought',
  'already_subscribed',
  'checkout_busy',
  'rate_limited',
  'payments_unavailable',
  'unverified',
] as const

export type CheckoutRefusal = (typeof CHECKOUT_REFUSALS)[number]

export type CheckoutAnswer =
  | { result: 'accepted'; url: string }
  | { result: CheckoutRefusal }
  | { result: 'network' }
  /** `detail` holds only the status and the code of the function: no URL, no session. */
  | { result: 'unexpected'; detail: string }

const MESSAGES: Record<Exclude<CheckoutAnswer['result'], 'accepted'>, string> = {
  already_bought: 'Vous avez déjà acheté le Pack Découverte.',
  already_subscribed: 'Vous avez déjà un abonnement.',
  checkout_busy: 'Un paiement est déjà en cours. Réessayez dans un instant.',
  rate_limited: 'Trop de tentatives. Réessayez dans une heure.',
  payments_unavailable: 'Le paiement est momentanément indisponible. Réessayez plus tard.',
  unverified: 'Confirmez votre adresse email pour acheter un pack.',
  network: 'Connexion impossible. Vérifiez votre réseau puis réessayez.',
  unexpected: 'Une erreur est survenue. Réessayez.',
}

/** The message of a refused Checkout. Only an unexpected answer is reported. */
export function explainCheckout(answer: Exclude<CheckoutAnswer, { result: 'accepted' }>): string {
  if (answer.result === 'unexpected') reportError(new Error(`Unexpected answer: ${answer.detail}`))
  return MESSAGES[answer.result]
}

const CHOSEN_KEY = 'showroom:checkout-offer'

/** Kept for the payment return page, whose address holds only the session id. */
export function rememberOffer(offer: OfferId) {
  try {
    sessionStorage.setItem(CHOSEN_KEY, offer)
  } catch {
    // Storage off: the return page does not know the offer, and reads both the ledger and the subscriptions.
  }
}

/** What a Checkout session buys: credits once, or a subscription. */
export type CheckoutKind = 'pack' | 'subscription'

/**
 * The kind of the last offer chosen in this tab, or `null` when the tab does not know it: storage
 * off or cleared, or a return opened in another tab or browser.
 */
export function chosenKind(): CheckoutKind | null {
  try {
    const offer = sessionStorage.getItem(CHOSEN_KEY)
    if (offer === 'starter' || offer === 'pro') return 'subscription'
    return offer === 'discovery' ? 'pack' : null
  } catch {
    return null
  }
}

const STRIPE_CHECKOUT = 'https://checkout.stripe.com/'

/** Only Stripe Checkout, or a page of the app (the simulated provider), may be opened. */
export const isCheckoutUrl = (url: string, appOrigin: string) =>
  url.startsWith(STRIPE_CHECKOUT) || url.startsWith(`${appOrigin}/`)

const isRefusal = (code: unknown): code is CheckoutRefusal =>
  CHECKOUT_REFUSALS.includes(code as CheckoutRefusal)

/**
 * Asks `checkout` for the Checkout page of an offer. For the user that the page asked: the function
 * refuses another session. The URL is accepted only if `isCheckoutUrl` allows it.
 */
export async function startCheckout(
  client: SupabaseClient,
  offer: OfferId,
  userId: string,
  appOrigin: string,
): Promise<CheckoutAnswer> {
  const { data, error } = await client.functions.invoke<{ url?: unknown }>('checkout', {
    body: { offer },
    headers: { 'X-Garage-Owner': userId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    const code = await response
      .json()
      .then((answer: unknown) => (answer as { error?: unknown } | null)?.error)
      .catch(() => undefined)
    if (isRefusal(code)) return { result: code }
    // The function answers only a code: no customer, session or amount.
    const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)
    return { result: 'unexpected', detail: `checkout ${response.status}${known ? ` ${code}` : ''}` }
  }
  if (error) return { result: 'unexpected', detail: 'checkout relay' }
  const url = data?.url
  if (typeof url !== 'string') return { result: 'unexpected', detail: 'checkout without url' }
  return isCheckoutUrl(url, appOrigin)
    ? { result: 'accepted', url }
    : { result: 'unexpected', detail: 'checkout foreign url' }
}
