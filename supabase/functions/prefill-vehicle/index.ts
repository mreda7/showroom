// Supabase Edge Function: suggests the make and model of a draft from its first photo. See prefill.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handlePrefill, QuotaExceeded, type Status, type Store } from './prefill.ts'
import { chooseVision } from './vision.ts'

const BUCKET = 'raw-uploads'

// The service role ignores RLS: the table is closed to the clients.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

interface ReservationRow {
  status: Status
  make_model: string | null
  created: boolean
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
  async balance(userId) {
    const { data, error } = await admin
      .from('credit_balances')
      .select('balance')
      .eq('user_id', userId)
      .maybeSingle<{ balance: number }>()
    if (error) throw error
    return data?.balance ?? 0
  },
  async reserve(userId, draftId) {
    const { data, error } = await admin
      .rpc('reserve_prefill', { owner: userId, draft: draftId })
      .single<ReservationRow>()
    if (error?.message === 'quota_exceeded') throw new QuotaExceeded()
    if (error) throw error
    return data
  },
  async release(userId, draftId) {
    const { error } = await admin
      .from('vehicle_prefills')
      .delete()
      .eq('user_id', userId)
      .eq('draft_id', draftId)
      .eq('status', 'pending')
    if (error) throw error
  },
  async download(path) {
    // Read the object only if it exists: a download error does not tell a missing file apart.
    const folder = path.slice(0, path.lastIndexOf('/'))
    const name = path.slice(path.lastIndexOf('/') + 1)
    const listed = await admin.storage.from(BUCKET).list(folder, { search: name, limit: 1 })
    if (listed.error) throw listed.error
    if (!listed.data.some((object) => object.name === name)) return null
    const { data, error } = await admin.storage.from(BUCKET).download(path)
    if (error) throw error
    return { bytes: new Uint8Array(await data.arrayBuffer()), type: data.type }
  },
  async finish(userId, draftId, outcome) {
    const { error } = await admin
      .from('vehicle_prefills')
      .update(outcome)
      .eq('user_id', userId)
      .eq('draft_id', draftId)
      .eq('status', 'pending')
    if (error) throw error
  },
}

Deno.serve((request) =>
  handlePrefill(
    request,
    store,
    chooseVision((name) => Deno.env.get(name)),
  ),
)
