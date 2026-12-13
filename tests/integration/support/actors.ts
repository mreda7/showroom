import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { inject } from 'vitest'

import { newTestEmail } from './sweep'

export interface TestUser {
  id: string
  client: SupabaseClient
}

export interface TestActors {
  userA: TestUser
  userB: TestUser
  /** A visitor: the publishable key and no session. */
  anonymous: SupabaseClient
  /** Ignores RLS. Only for setup and verification, never for the access under test. */
  admin: SupabaseClient
  /** Deletes both users. */
  cleanup: () => Promise<void>
}

/** Two signed-in users, a visitor and an administrator, on the local stack. */
export async function createTestActors(): Promise<TestActors> {
  const { apiUrl, publishableKey, secretKey } = inject('stack')
  const connect = (key: string) =>
    createClient(apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })

  const admin = connect(secretKey)
  const createdIds: string[] = []

  const cleanup = async () => {
    for (const id of [...createdIds]) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) throw error
      // Only now: a user that could not be deleted stays in the list for another try.
      createdIds.splice(createdIds.indexOf(id), 1)
    }
  }

  const createUser = async (): Promise<TestUser> => {
    const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
    const created = await admin.auth.admin.createUser({ ...credentials, email_confirm: true })
    if (created.error) throw created.error
    const { id } = created.data.user
    createdIds.push(id)

    const client = connect(publishableKey)
    const { error } = await client.auth.signInWithPassword(credentials)
    if (error) throw error
    return { id, client }
  }

  try {
    const userA = await createUser()
    const userB = await createUser()
    return { userA, userB, anonymous: connect(publishableKey), admin, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}
