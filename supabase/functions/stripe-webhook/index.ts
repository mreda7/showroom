// Supabase Edge Function: the webhook of Stripe calls it. See webhook.ts.
// supabase/config.jsonc: verify_jwt is false (Stripe sends no Supabase key; its signature is checked).
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { chooseSubscriptionPayments, type Offer } from '../_shared/payments.ts'
import {
  type BillingStore,
  handleWebhook,
  type Store,
  UnknownSession,
  WrongOwner,
} from './webhook.ts'

// The service role ignores RLS: the tables are closed to the clients, or read-only.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const store: Store = {
  async ownerOf(sessionId) {
    const { data, error } = await admin
      .from('checkout_sessions')
      .select('user_id')
      .eq('stripe_session_id', sessionId)
      .maybeSingle<{ user_id: string }>()
    if (error) throw error
    return data?.user_id ?? null
  },
  async offerOf(sessionId) {
    const { data, error } = await admin
      .from('checkout_sessions')
      .select('offer')
      .eq('stripe_session_id', sessionId)
      .maybeSingle<{ offer: Offer }>()
    if (error) throw error
    return data?.offer ?? null
  },
  async grant(sessionId) {
    const { error } = await admin.rpc('grant_checkout', { session: sessionId })
    if (error?.message === 'unknown_session') throw new UnknownSession()
    if (error) throw error
  },
  async close(sessionId, status) {
    const { error } = await admin
      .from('checkout_sessions')
      .update({ status })
      .eq('stripe_session_id', sessionId)
      .eq('status', 'open')
    if (error) throw error
  },
}

const billingStore: BillingStore = {
  async userOfCustomer(customer) {
    const { data, error } = await admin
      .from('garage_profiles')
      .select('user_id')
      .eq('stripe_customer_id', customer)
      .maybeSingle<{ user_id: string }>()
    if (error) throw error
    return data?.user_id ?? null
  },
  async syncSubscription(sync) {
    const { error } = await admin.rpc('sync_subscription', {
      owner: sync.owner,
      subscription: sync.subscription,
      plan: sync.plan,
      status: sync.status,
      period_end: sync.periodEnd.toISOString(),
      cancel_at_period_end: sync.cancelAtPeriodEnd,
      synced_at: sync.syncedAt.toISOString(),
    })
    if (error?.message === 'invalid_argument') throw new WrongOwner()
    if (error) throw error
  },
  async grantInvoice(grant) {
    const { error } = await admin.rpc('grant_invoice', {
      owner: grant.owner,
      invoice: grant.invoice,
      credits: grant.credits,
      expires: grant.expires.toISOString(),
    })
    if (error?.message === 'invalid_argument') throw new WrongOwner()
    if (error) throw error
  },
  async newerDuplicate(owner) {
    const { data, error } = await admin.rpc('newer_duplicate_subscription', { owner })
    if (error) throw error
    return typeof data === 'string' ? data : null
  },
}

const get = (name: string) => Deno.env.get(name)
const billing = { payments: chooseSubscriptionPayments(get), store: billingStore }

Deno.serve((request) => handleWebhook(request, store, get, Date.now(), billing))
