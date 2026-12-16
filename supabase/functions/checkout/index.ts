// Supabase Edge Function: a verified user opens a Stripe Checkout for an offer. See checkout.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { choosePayments } from '../_shared/payments.ts'
import { handleCheckout, Refused, type Reservation, type Store } from './checkout.ts'

// The service role ignores RLS: the table is closed to the clients.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const REFUSALS: readonly string[] = [
  'already_bought',
  'already_subscribed',
  'checkout_busy',
  'rate_limited',
]

interface ReservationRow {
  id: string
  status: Reservation['status']
  stripe_session_id: string | null
}

const store: Store = {
  async findUser(token) {
    const { data, error } = await admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async isVerified(userId) {
    const { data, error } = await admin.auth.admin.getUserById(userId)
    if (error) throw error
    return Boolean(data.user.email_confirmed_at)
  },
  async customerOf(userId) {
    const { data, error } = await admin
      .from('garage_profiles')
      .select('stripe_customer_id')
      .eq('user_id', userId)
      .maybeSingle<{ stripe_customer_id: string | null }>()
    if (error) throw error
    return data ? { customer: data.stripe_customer_id } : null
  },
  async saveCustomer(userId, customer) {
    // A parallel request may have stored one first: the stored one wins.
    const { error } = await admin
      .from('garage_profiles')
      .update({ stripe_customer_id: customer })
      .eq('user_id', userId)
      .is('stripe_customer_id', null)
    if (error) throw error
    const { data, error: readError } = await admin
      .from('garage_profiles')
      .select('stripe_customer_id')
      .eq('user_id', userId)
      .single<{ stripe_customer_id: string | null }>()
    if (readError) throw readError
    if (!data.stripe_customer_id) throw new Error('customer_not_stored')
    return data.stripe_customer_id
  },
  async reserve(userId, offer, credits) {
    const { data, error } = await admin
      .rpc('reserve_checkout', { owner: userId, offer, credits })
      .single<ReservationRow>()
    if (error && REFUSALS.includes(error.message)) {
      throw new Refused(error.message as Refused['code'])
    }
    if (error) throw error
    return { id: data.id, status: data.status, sessionId: data.stripe_session_id }
  },
  async open(id, sessionId, expiresAt) {
    const { error } = await admin
      .from('checkout_sessions')
      .update({ status: 'open', stripe_session_id: sessionId, expires_at: expiresAt.toISOString() })
      .eq('id', id)
      .eq('status', 'creating')
    if (error) throw error
  },
  async close(id, from, status) {
    const { error } = await admin
      .from('checkout_sessions')
      .update({ status })
      .eq('id', id)
      .eq('status', from)
    if (error) throw error
  },
}

Deno.serve((request) => {
  const get = (name: string) => Deno.env.get(name)
  return handleCheckout(request, store, choosePayments(get), get)
})
