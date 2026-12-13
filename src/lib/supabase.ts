import { createClient } from '@supabase/supabase-js'

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`)
  return value
}

const url = required('VITE_SUPABASE_URL', import.meta.env.VITE_SUPABASE_URL)
const key = required('VITE_SUPABASE_PUBLISHABLE_KEY', import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)

/** Acts with the rights of the signed-in user: row level security decides what it can see. */
export const supabase = createClient(url, key, { auth: { flowType: 'pkce' } })

/**
 * Only confirms an address. The server answers with a session, which must not become the one of the
 * application: this client keeps nothing in the browser.
 */
export const confirmationClient = createClient(url, key, {
  auth: {
    storageKey: 'confirmation',
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
})
