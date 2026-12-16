// Supabase Edge Function: a verified user opens the Stripe customer portal. See portal.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { choosePortal } from '../_shared/payments.ts'
import { handlePortal, type Store } from './portal.ts'

// The service role reads the customer of the profile: the client never sends it.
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
}

Deno.serve((request) => {
  const get = (name: string) => Deno.env.get(name)
  return handlePortal(request, store, choosePortal(get), get)
})
