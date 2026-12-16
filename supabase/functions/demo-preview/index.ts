// Supabase Edge Function: the demo of a visitor without an account. See demo.ts.
import { createClient } from '@supabase/supabase-js'

import { type Generate, handleDemo } from './demo.ts'
import { createDemoStore } from './store.ts'

// The service role ignores RLS: the demo table and bucket are closed to clients.
const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

// The generation and its watermark come with BON-268: until then every attempt fails, and fails
// without using the demo.
const generate: Generate = () => Promise.reject(new Error('not_configured'))

const store = createDemoStore(admin)

Deno.serve((request) => handleDemo(request, { store, generate, get: (name) => Deno.env.get(name) }))
