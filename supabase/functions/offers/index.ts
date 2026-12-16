// Supabase Edge Function: a signed-in user reads the offers and their prices. See offers.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { choosePayments, simulatedStripe } from '../_shared/payments.ts'
import { createStripe } from '../_shared/stripe.ts'
import { handleOffers, type ListedPrice, type Prices, type Store } from './offers.ts'

// The service role ignores RLS: the table is closed to the clients.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const store: Store = {
  async findUser(token) {
    const { data, error } = await admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async discoveryBought(userId) {
    const { data, error } = await admin
      .from('checkout_sessions')
      .select('id')
      .eq('user_id', userId)
      .eq('offer', 'discovery')
      .eq('status', 'complete')
      .limit(1)
    if (error) throw error
    return data.length > 0
  },
}

/** The simulated catalogue has no billing interval: its subscriptions are monthly. */
const simulatedPrices: Prices = {
  async list(lookupKeys) {
    const listed = await simulatedStripe.listPrices(lookupKeys)
    return listed.map((price) => ({
      ...price,
      recurring: price.type === 'recurring' ? { interval: 'month' } : null,
    }))
  },
}

/** The Prices of the environment, or null when `choosePayments` finds payments not configured. */
function choosePrices(get: (name: string) => string | undefined): Prices | null {
  if (!choosePayments(get)) return null
  if (get('PAYMENT_PROVIDER') === 'simulated') return simulatedPrices
  // `choosePayments` checked the key and its mode. Stripe answers every field of the Price.
  const stripe = createStripe(get('STRIPE_SECRET_KEY') ?? '')
  return { list: async (lookupKeys) => (await stripe.listPrices(lookupKeys)) as ListedPrice[] }
}

Deno.serve((request) =>
  handleOffers(
    request,
    store,
    choosePrices((name) => Deno.env.get(name)),
  ),
)
