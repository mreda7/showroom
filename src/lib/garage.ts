import { isAuthError, type SupabaseClient } from '@supabase/supabase-js'

import type { Answer } from '@/lib/account'

/** `unreadable` is never a reason to ask for the name: the profile may hold one. */
export type Garage = 'named' | 'missing' | 'unreadable'

/** Whether the profile of the signed-in user holds a name. Row level security picks the row. */
export async function readGarage(client: SupabaseClient): Promise<Garage> {
  // No retry: the caller does not wait that long.
  const { data } = await client
    .from('garage_profiles')
    .select('garage_name')
    .retry(false)
    .overrideTypes<{ garage_name: string | null }[], { merge: false }>()
  const profile = data?.[0]
  if (!profile) return 'unreadable'
  return profile.garage_name === null ? 'missing' : 'named'
}

/**
 * For the user that the page asked, and not for the session of this moment: row level security then
 * refuses the request when another account replaced it.
 */
export async function saveGarageName(
  client: SupabaseClient,
  name: string,
  userId: string,
): Promise<Answer> {
  const { data: current, error: sessionError } = await client.auth.getSession()
  // The client gives this status to a request without answer.
  if (isAuthError(sessionError) && sessionError.status === 0) return { result: 'network' }
  if (!current.session) return { result: 'unexpected', detail: 'no session' }

  const { data, error, status } = await client
    .from('garage_profiles')
    .update({ garage_name: name })
    .eq('user_id', userId)
    .select('id')
  if (error) {
    // Only the code: the text of the server may repeat the name.
    return status === 0
      ? { result: 'network' }
      : { result: 'unexpected', detail: `${status} ${error.code}`.trim() }
  }
  return data.length === 1 ? { result: 'accepted' } : { result: 'unexpected', detail: 'no profile' }
}
