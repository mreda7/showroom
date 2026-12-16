import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import { readFailure, type OnRefused } from '@/lib/credits'

/** The Stripe statuses of a subscription that is not ended: one at most per user. */
export const NON_ENDED = [
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'paused',
] as const

export type SubscriptionStatus = (typeof NON_ENDED)[number]

/** A subscription as the client reads it: no Stripe id, no amount. */
export interface Subscription {
  plan: 'starter' | 'pro'
  status: SubscriptionStatus
  current_period_end: string
  cancel_at_period_end: boolean
}

const isNonEnded = (row: { status: string }): row is Subscription =>
  NON_ENDED.includes(row.status as SubscriptionStatus)

/**
 * The subscription of the signed-in user that is not ended, or null. Row level security picks the
 * rows. `network` when no answer came; otherwise `unreadable`, told to `onRefused`.
 */
export async function readSubscription(
  client: SupabaseClient,
  onRefused?: OnRefused,
): Promise<Subscription | null | 'network' | 'unreadable'> {
  // No retry: the screens offer to read again.
  const { data, error, status } = await client
    .from('subscriptions')
    .select('plan,status,current_period_end,cancel_at_period_end')
    .order('created_at', { ascending: false })
    .retry(false)
    .overrideTypes<(Omit<Subscription, 'status'> & { status: string })[], { merge: false }>()
  if (error) return readFailure(status, error.code, onRefused)
  return data.find(isNonEnded) ?? null
}

export type PortalAnswer =
  | { result: 'accepted'; url: string }
  | { result: 'network' | 'unavailable' }
  /** `detail` holds only the status and the code of the function: no URL, no customer. */
  | { result: 'unexpected'; detail: string }

const STRIPE_PORTAL = 'https://billing.stripe.com/'

/** Only the Stripe portal, or a page of the app (the simulated provider), may be opened. */
const isPortalUrl = (url: string, appOrigin: string) =>
  url.startsWith(STRIPE_PORTAL) || url.startsWith(`${appOrigin}/`)

/**
 * Asks `billing-portal` for the customer portal of the user that the page asked: the function refuses
 * another session. The URL is accepted only if it is the Stripe portal or a page of the app.
 */
export async function openBillingPortal(
  client: SupabaseClient,
  userId: string,
  appOrigin: string,
): Promise<PortalAnswer> {
  const { data, error } = await client.functions.invoke<{ url?: unknown }>('billing-portal', {
    body: {},
    headers: { 'X-Garage-Owner': userId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    const code = await response
      .json()
      .then((answer: unknown) => (answer as { error?: unknown } | null)?.error)
      .catch(() => undefined)
    if (code === 'payments_unavailable') return { result: 'unavailable' }
    const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)
    return {
      result: 'unexpected',
      detail: `billing-portal ${response.status}${known ? ` ${code}` : ''}`,
    }
  }
  if (error) return { result: 'unexpected', detail: 'billing-portal relay' }
  const url = data?.url
  if (typeof url !== 'string') return { result: 'unexpected', detail: 'billing-portal without url' }
  return isPortalUrl(url, appOrigin)
    ? { result: 'accepted', url }
    : { result: 'unexpected', detail: 'billing-portal foreign url' }
}
