// Supabase Edge Function: a signed-in user sends the raw bytes of their garage logo. See logo.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleLogo, type Store } from './logo.ts'

const BUCKET = 'garage-logos'

// The service role ignores RLS: the client has no write access to the bucket nor to logo_path.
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
  async saveLogo(userId, path, bytes, type) {
    const upload = await admin.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: type, upsert: true })
    if (upload.error) throw upload.error
    const update = await admin
      .from('garage_profiles')
      .update({ logo_path: path })
      .eq('user_id', userId)
    if (update.error) throw update.error
  },
}

Deno.serve((request) => handleLogo(request, store))
