import { createClient } from '@supabase/supabase-js'

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`)
  return value
}

/** The address of the project, as the browser reaches it. */
export const supabaseUrl = required('VITE_SUPABASE_URL', import.meta.env.VITE_SUPABASE_URL)
const url = supabaseUrl
const key = required('VITE_SUPABASE_PUBLISHABLE_KEY', import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)

/** Where the browser keeps the session. The same name as the default one of the client. */
export const SESSION_KEY = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`

/** Acts with the rights of the signed-in user: row level security decides what it can see. */
export const supabase = createClient(url, key, {
  auth: { flowType: 'pkce', storageKey: SESSION_KEY },
})

/** Public: which ways to sign in the project offers. */
export const readAuthSettings = () => fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })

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
