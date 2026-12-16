import type { SupabaseClient } from '@supabase/supabase-js'

import { readFailure, type OnRefused } from '@/lib/credits'

/** The id of a Stripe Checkout session, as the return URL gives it. */
export const CHECKOUT_SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/

/** `pending` until the webhook grants the credits; then the amount granted. */
export type PaymentStatus = { credited: number } | 'pending' | 'network' | 'unreadable'

/**
 * Whether the webhook granted the credits of this Checkout session: a read of its own ledger entry.
 * Row level security returns only the rows of the user. Never a write: credits come only from the
 * webhook.
 */
export async function readPaymentStatus(
  client: SupabaseClient,
  sessionId: string,
  onRefused?: OnRefused,
): Promise<PaymentStatus> {
  // No retry: the page reads again on its own schedule.
  const { data, error, status } = await client
    .from('credit_ledger')
    .select('amount')
    .eq('reference', `checkout:${sessionId}`)
    .retry(false)
    .overrideTypes<{ amount: number }[], { merge: false }>()
  if (error) return readFailure(status, error.code, onRefused)
  const entry = data[0]
  return entry ? { credited: entry.amount } : 'pending'
}
