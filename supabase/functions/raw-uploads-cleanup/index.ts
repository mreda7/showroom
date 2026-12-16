// Supabase Edge Function: pg_cron calls it every hour to delete the old vehicle photos. See cleanup.ts.
// supabase/config.jsonc: verify_jwt false, the function checks its own secret instead.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleCleanup, type Store } from './cleanup.ts'

const BUCKET = 'raw-uploads'

// The service role reads `storage.objects` and removes any file of the bucket.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const store: Store = {
  async listExpired() {
    const { data, error } = await admin
      .rpc('raw_uploads_to_delete', { max_age: '24 hours' })
      .returns<string[]>()
    if (error) throw error
    return data ?? []
  },
  async remove(paths) {
    const { data, error } = await admin.storage.from(BUCKET).remove(paths)
    if (error) throw error
    return data.length
  },
}

Deno.serve((request) =>
  handleCleanup(request, store, Deno.env.get('RAW_UPLOADS_CLEANUP_SECRET') ?? ''),
)
