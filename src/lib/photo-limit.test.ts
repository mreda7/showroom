import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { readPhotoLimit } from '@/lib/photo-limit'
import { supabase } from '@/lib/supabase'
import { creditRequests, credits, openSession, startAuthServer } from '@/test/auth-server'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each([
  ['a subscription credit', { subscription: 3 }, { limit: 6, balance: 3 }],
  ['a purchase credit', { purchase: 1 }, { limit: 6, balance: 1 }],
  ['a trial and a purchase credit', { trial: 1, purchase: 1 }, { limit: 6, balance: 2 }],
  ['only a trial credit', { trial: 1 }, { limit: 4, balance: 1 }],
  ['no credit left', { subscription: 0 }, { limit: 6, balance: 0 }],
])('with %s, the limit is %j', async (_, balance, expected) => {
  server.answerCredits(credits(balance))

  expect(await readPhotoLimit(supabase)).toEqual(expected)
  expect(creditRequests[0]?.get('select')).toBe('balance,subscription,trial,purchase')
})

test('without a row, the balance is 0 and the limit is 6', async () => {
  server.answerCredits(credits())

  expect(await readPhotoLimit(supabase)).toEqual({ limit: 6, balance: 0 })
})

test.each([
  ['an error of the server', { status: 500, body: { code: 'XX000', message: 'Failure' } }],
  ['no network', 'offline' as const],
])('after %s, the limit is unreadable', async (_, answer) => {
  server.answerCredits(answer)

  expect(await readPhotoLimit(supabase)).toBe('unreadable')
})
