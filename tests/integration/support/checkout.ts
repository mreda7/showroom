import type { SupabaseClient } from '@supabase/supabase-js'
import { vi } from 'vitest'

import {
  Refused,
  type Reservation,
  type Store,
} from '../../../supabase/functions/checkout/checkout.ts'

const REFUSALS: readonly string[] = [
  'already_bought',
  'already_subscribed',
  'checkout_busy',
  'rate_limited',
]

/** The store of the function `checkout`, on the real database, through the service role as index.ts. */
export function checkoutStore(admin: SupabaseClient): Store {
  return {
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
      if (!data.stripe_customer_id) throw new Error('no customer')
      return data.stripe_customer_id
    },
    async reserve(userId, offer, credits) {
      const { data, error } = await admin
        .rpc('reserve_checkout', { owner: userId, offer, credits })
        .single<{ id: string; status: Reservation['status']; stripe_session_id: string | null }>()
      if (error && REFUSALS.includes(error.message)) {
        throw new Refused(error.message as Refused['code'])
      }
      if (error) throw error
      return { id: data.id, status: data.status, sessionId: data.stripe_session_id }
    },
    async open(id, sessionId, expiresAt) {
      const { error } = await admin
        .from('checkout_sessions')
        .update({
          status: 'open',
          stripe_session_id: sessionId,
          expires_at: expiresAt.toISOString(),
        })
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
}

const STRIPE = 'https://api.stripe.com/v1'

export interface StripeCall {
  method: string
  path: string
  search: URLSearchParams
  headers: Headers
}

/** A fictitious catalogue: the amounts are obviously not real ones. */
const CATALOGUE = ['discovery', 'starter', 'pro'].map((lookupKey) => ({
  id: `price_test_${lookupKey}`,
  active: true,
  currency: 'eur',
  type: lookupKey === 'discovery' ? 'one_time' : 'recurring',
  lookup_key: lookupKey,
  unit_amount: 1000,
  tax_behavior: 'inclusive',
  metadata: { credits: '30' },
  recurring: lookupKey === 'discovery' ? null : { interval: 'month' },
}))

/**
 * Stripe behind the real client: only the network is fake. `subscriptions` holds the subscriptions of
 * each customer, as `GET /v1/subscriptions?customer=` lists them. Sessions stay open. Any other host
 * (the local stack) goes through. `slow` delays each session creation, to overlap two requests.
 */
export function fakeStripe({ slow = 0 } = {}) {
  const original = globalThis.fetch
  const calls: StripeCall[] = []
  const subscriptions = new Map<string, { id: string; status: string }[]>()
  const sessions = new Map<string, string>()
  const reply = (body: object) => new Response(JSON.stringify(body), { status: 200 })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!url.href.startsWith(STRIPE)) return original(input, init)
    const path = url.pathname.replace('/v1', '')
    const method = init.method ?? 'GET'
    calls.push({ method, path, search: url.searchParams, headers: new Headers(init.headers) })
    if (path === '/prices') {
      const keys = url.searchParams.getAll('lookup_keys[]')
      return reply({ data: CATALOGUE.filter(({ lookup_key }) => keys.includes(lookup_key)) })
    }
    if (path === '/subscriptions') {
      const customer = url.searchParams.get('customer') ?? ''
      const data = (subscriptions.get(customer) ?? []).map((found) => ({
        ...found,
        object: 'subscription',
        customer,
      }))
      return reply({ object: 'list', data, has_more: false })
    }
    if (path === '/customers') return reply({ id: `cus_test_${crypto.randomUUID().slice(0, 8)}` })
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60
    if (path === '/checkout/sessions') {
      if (slow > 0) await new Promise((resolve) => setTimeout(resolve, slow))
      const id = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
      const sessionUrl = `https://checkout.stripe.com/c/pay/${id}`
      sessions.set(id, sessionUrl)
      return reply({ id, url: sessionUrl, status: 'open', expires_at: expires })
    }
    const id = path.replace('/checkout/sessions/', '')
    const found = sessions.get(id)
    return reply({
      id,
      url: found ?? null,
      status: found ? 'open' : 'expired',
      expires_at: expires,
    })
  })
  const created = () => calls.filter(({ path }) => path === '/checkout/sessions')
  return { calls, created, subscriptions }
}
