import { beforeEach, expect, test } from 'vitest'

import { deleteAccount, explainAccountDeletion } from '@/lib/account-deletion'
import { supabase } from '@/lib/supabase'
import { deleteAccountRequests, openSession, startAuthServer } from '@/test/auth-server'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

test('a deleted account is accepted, and only the owner header is sent', async () => {
  expect(await deleteAccount(supabase, 'fictitious-user')).toEqual({ result: 'accepted' })
  expect(deleteAccountRequests).toEqual([{ owner: 'fictitious-user', body: null }])
})

test('a sign-in too old, 403, asks to sign in again', async () => {
  server.answerDeleteAccount({ status: 403, body: { error: 'reauthentication_needed' } })

  expect(await deleteAccount(supabase, 'fictitious-user')).toEqual({ result: 'reauthenticate' })
})

test('a processing vehicle, 409 processing, is refused', async () => {
  server.answerDeleteAccount({ status: 409, body: { error: 'processing' } })

  expect(await deleteAccount(supabase, 'fictitious-user')).toEqual({ result: 'processing' })
})

test('no answer is a network failure', async () => {
  server.answerDeleteAccount('offline')

  expect(await deleteAccount(supabase, 'fictitious-user')).toEqual({ result: 'network' })
})

test.each([
  [
    'another account, 409 wrong_user',
    { status: 409, body: { error: 'wrong_user' } },
    'delete account 409',
  ],
  ['a server error', { status: 500, body: { error: 'unexpected' } }, 'delete account 500'],
  ['a refused session', { status: 401, body: { error: 'unauthorized' } }, 'delete account 401'],
  ['a 200 without deletion', { status: 200, body: {} }, 'delete account body'],
])('%s is unexpected, with its status only', async (_, answer, detail) => {
  server.answerDeleteAccount(answer)

  expect(await deleteAccount(supabase, 'fictitious-user')).toEqual({ result: 'unexpected', detail })
})

test('payments unavailable, 503 payments_unavailable, asks to retry later', async () => {
  server.answerDeleteAccount({ status: 503, body: { error: 'payments_unavailable' } })

  const answer = await deleteAccount(supabase, 'fictitious-user')

  expect(answer).toEqual({ result: 'payments' })
  expect(explainAccountDeletion(answer)).toBe(
    'Le paiement est momentanément indisponible. Réessayez plus tard.',
  )
})
