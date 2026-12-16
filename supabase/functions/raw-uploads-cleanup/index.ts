// Supabase Edge Function: pg_cron calls it every hour to delete the old and expired vehicle photos, in
// raw-uploads and showroom-outputs, and the demo files. See cleanup.ts.
// supabase/config.jsonc: verify_jwt false, the function checks its own secret instead.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

import { handleCleanup, type Store } from './cleanup.ts'

// The service role reads `storage.objects` and removes any file of the buckets.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

/** The names that a database function lists, the oldest first. */
async function listed(name: string, args?: Record<string, string>): Promise<string[]> {
  const { data, error } = await admin.rpc(name, args).returns<string[]>()
  if (error) throw error
  return data ?? []
}

/** A bucket whose files to delete come from `list`. */
const bucketStore = (bucket: string, list: () => Promise<string[]>): Store => ({
  listExpired: list,
  async remove(paths) {
    const { data, error } = await admin.storage.from(bucket).remove(paths)
    if (error) throw error
    return data.length
  },
})

const stores = [
  bucketStore('raw-uploads', () => listed('raw_uploads_to_delete', { max_age: '24 hours' })),
  bucketStore('showroom-outputs', () => listed('showroom_outputs_to_delete')),
  bucketStore('demo', () => listed('demo_files_to_delete', { max_age: '24 hours' })),
]

Deno.serve((request) =>
  handleCleanup(request, stores, Deno.env.get('RAW_UPLOADS_CLEANUP_SECRET') ?? ''),
)
