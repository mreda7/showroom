// Supabase Edge Function: the webhook of Stripe calls it. See webhook.ts.
// supabase/config.jsonc: verify_jwt is false (Stripe sends no Supabase key; its signature is checked).
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleWebhook, type Store, UnknownSession } from './webhook.ts'

// The service role ignores RLS: the table is closed to the clients.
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

Deno.serve((request) => handleWebhook(request, store, (name) => Deno.env.get(name), Date.now()))
