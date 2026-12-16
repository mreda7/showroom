import type { SupabaseClient } from '@supabase/supabase-js'

import { explain } from '@/lib/account-messages'
import { withCampaign } from '@/lib/campaign'

export const GOOGLE_FAILED = 'La connexion avec Google a échoué. Réessayez.'

/** The public settings of the project say whether its Google provider is on. */
export async function offersGoogle(readSettings: () => Promise<Response>): Promise<boolean> {
  try {
    const response = await readSettings()
    const settings = (await response.json()) as { external?: { google?: unknown } } | null
    return response.ok && settings?.external?.google === true
  } catch {
    return false
  }
}

/**
 * Leaves the application. Google then sends the browser back to `page`, with the campaign of `search`:
 * the application reads it there.
 */
export async function leaveForGoogle(
  client: SupabaseClient,
  page: '/connexion' | '/inscription',
  search = '',
): Promise<boolean> {
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}${withCampaign(page, search)}` },
    })
    return !error
  } catch {
    return false
  }
}

interface Address {
  search: string
  hash: string
}

/**
 * The message for a return without a session, or nothing when the address is not a return. Anyone can
 * write these values, so none of them is ever displayed.
 */
export function explainGoogleReturn({ search, hash }: Address): string | undefined {
  const query = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.replace(/^#/, ''))
  const read = (name: string) => query.get(name) ?? fragment.get(name)
  const error = read('error')
  const code = read('error_code')

  // The key of the hook `refuse_disposable_email`: the server gives it no code of its own.
  if (read('error_description') === 'disposable_email_domain') {
    return explain({ result: 'disposable_email' })
  }
  // With a code, the refusal comes from the auth server, not from the user.
  if (error === 'access_denied' && !code) return 'Connexion avec Google annulée.'
  // A `code` that is still there could not be exchanged for a session.
  return error || code || query.has('code') ? GOOGLE_FAILED : undefined
}
