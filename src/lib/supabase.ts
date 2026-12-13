import { createClient } from '@supabase/supabase-js'

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`)
  return value
}

/** Acts with the rights of the signed-in user: row level security decides what it can see. */
export const supabase = createClient(
  required('VITE_SUPABASE_URL', import.meta.env.VITE_SUPABASE_URL),
  required('VITE_SUPABASE_PUBLISHABLE_KEY', import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY),
)
