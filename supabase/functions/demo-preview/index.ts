// Supabase Edge Function: the demo of a visitor without an account. See demo.ts.
import { createClient } from '@supabase/supabase-js'

import { handleDemo } from './demo.ts'
import { createDemoGenerator } from './preview.ts'
import { createDemoStore } from './store.ts'

// The service role ignores RLS: the demo table and bucket are closed to clients.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const get = (name: string) => Deno.env.get(name)
const generate = createDemoGenerator(get)

const store = createDemoStore(admin)

Deno.serve((request) => handleDemo(request, { store, generate, get }))
