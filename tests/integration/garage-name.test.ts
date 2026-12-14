import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, expect, inject, test } from 'vitest'

import { logIn } from '@/lib/account'
import { readGarage, saveGarageName } from '@/lib/garage'

import { createTestActors, type TestActors } from './support/actors'
import { newTestEmail } from './support/sweep'

let actors: TestActors
let account: { email: string; password: string }
let userId: string

beforeAll(async () => {
  actors = await createTestActors()
  account = { email: newTestEmail(), password: crypto.randomUUID() }
  const { data, error } = await actors.admin.auth.admin.createUser({
    ...account,
    email_confirm: true,
    // What Google gives: never the name of a garage.
    user_metadata: { name: 'Jean Dupont', full_name: 'Jean Dupont' },
  })
  if (error) throw error
  userId = data.user.id
})

afterAll(async () => {
  await actors.admin.auth.admin.deleteUser(userId)
  await actors.cleanup()
})

async function openSession() {
  const { apiUrl, publishableKey } = inject('stack')
  const client = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, flowType: 'pkce' },
  })
  expect(await logIn(client, account)).toEqual({ result: 'accepted' })
  return client
}

test('the name is missing at the first session, saved, then present at the next one', async () => {
  const first = await openSession()
  expect(await readGarage(first)).toBe('missing')
  expect(await saveGarageName(first, 'Garage Test', userId)).toEqual({ result: 'accepted' })
  expect(await readGarage(first)).toBe('named')

  const { data } = await actors.admin.from('garage_profiles').select().eq('user_id', userId)
  expect(data).toMatchObject([{ garage_name: 'Garage Test' }])
  expect(await readGarage(await openSession())).toBe('named')
})

test('a session never saves the name of another user', async () => {
  const { client, id } = actors.userA
  expect(await saveGarageName(client, 'Forged', userId)).toEqual({
    result: 'unexpected',
    detail: 'no profile',
  })

  const { data } = await actors.admin
    .from('garage_profiles')
    .select('garage_name')
    .in('user_id', [userId, id])
  expect(data).not.toContainEqual({ garage_name: 'Forged' })
})

test('a visitor reads and saves nothing', async () => {
  expect(await readGarage(actors.anonymous)).toBe('unreadable')
  expect((await saveGarageName(actors.anonymous, 'Forged', userId)).result).toBe('unexpected')
})
