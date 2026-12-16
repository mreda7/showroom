// Supabase Edge Function: a signed-in user deletes their account and its files. See delete.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { chooseCustomerPayments } from '../_shared/payments.ts'
import { handleDeleteAccount, type AccountBilling, type Store, type StoredFile } from './delete.ts'

// The service role ignores RLS: it reads the billing rows, lists and removes the files, and deletes the
// auth user.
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
  async hasProcessingVehicle(userId) {
    const { count, error } = await admin
      .from('vehicles')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('status', 'processing')
    if (error) throw error
    return (count ?? 0) > 0
  },
  async listFiles(userId) {
    const { data, error } = await admin
      .rpc('user_storage_objects', { owner: userId })
      .returns<{ bucket_id: StoredFile['bucket']; name: string }[]>()
    if (error) throw error
    return data.map(({ bucket_id: bucket, name }) => ({ bucket, name }))
  },
  async remove(bucket, names) {
    const { error } = await admin.storage.from(bucket).remove(names)
    if (error) throw error
  },
  async deleteUser(userId) {
    // Hard deletion: the rows of the user go by cascade, the credit entries lose their owner.
    const { error } = await admin.auth.admin.deleteUser(userId)
    if (error) throw error
  },
}

const billingStore: AccountBilling['store'] = {
  async billingOf(userId) {
    const profile = await admin
      .from('garage_profiles')
      .select('stripe_customer_id')
      .eq('user_id', userId)
      .maybeSingle<{ stripe_customer_id: string | null }>()
    if (profile.error) throw profile.error
    const sessions = await admin
      .from('checkout_sessions')
      .select('stripe_session_id')
      .eq('user_id', userId)
      .eq('status', 'open')
      .returns<{ stripe_session_id: string }[]>()
    if (sessions.error) throw sessions.error
    return {
      customer: profile.data?.stripe_customer_id ?? null,
      openSessions: sessions.data.map(({ stripe_session_id: id }) => id),
    }
  },
}

Deno.serve((request) => {
  const payments = chooseCustomerPayments((name) => Deno.env.get(name))
  return handleDeleteAccount(request, store, { store: billingStore, payments })
})
