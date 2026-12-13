import { afterEach, beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_SUPABASE_URL', 'http://127.0.0.1:54321')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

test('creates the client when both variables are set', async () => {
  const { supabase } = await import('@/lib/supabase')

  expect(supabase.auth).toBeDefined()
})

test.each(['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'])(
  'throws an error that names %s when it is missing or empty',
  async (name) => {
    vi.stubEnv(name, undefined)
    await expect(import('@/lib/supabase')).rejects.toThrow(name)

    vi.resetModules()
    vi.stubEnv(name, '')
    await expect(import('@/lib/supabase')).rejects.toThrow(name)
  },
)
