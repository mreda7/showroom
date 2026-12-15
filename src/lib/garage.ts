import {
  FunctionsFetchError,
  FunctionsHttpError,
  isAuthError,
  type SupabaseClient,
} from '@supabase/supabase-js'

import type { Answer, Refusal } from '@/lib/account'

const LOGO_BUCKET = 'garage-logos'
/** Long enough to load the image, short enough to be useless once copied. */
const SIGNED_URL_SECONDS = 60
/** The limits of the bucket and of the function `garage-logo`. */
const LOGO_TYPES = ['image/png', 'image/jpeg']
export const MAX_LOGO_BYTES = 2_097_152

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

export interface GarageProfile {
  garageName: string | null
  phone: string | null
  logoPath: string | null
}

/** The profile of the signed-in user. Row level security picks the row. */
export async function readGarageProfile(
  client: SupabaseClient,
): Promise<GarageProfile | 'unreadable'> {
  // No retry: the page offers to read again.
  const { data } = await client
    .from('garage_profiles')
    .select('garage_name,phone,logo_path')
    .retry(false)
    .overrideTypes<
      { garage_name: string | null; phone: string | null; logo_path: string | null }[],
      { merge: false }
    >()
  const profile = data?.[0]
  if (!profile) return 'unreadable'
  return { garageName: profile.garage_name, phone: profile.phone, logoPath: profile.logo_path }
}

/** `network` when the session cannot be read for lack of network, `unexpected` without session. */
async function checkSession(
  client: SupabaseClient,
): Promise<(Answer & { result: Refusal }) | undefined> {
  const { data, error } = await client.auth.getSession()
  // The client gives this status to a request without answer.
  if (isAuthError(error) && error.status === 0) return { result: 'network' }
  return data.session ? undefined : { result: 'unexpected', detail: 'no session' }
}

/**
 * For the user that the page asked, and not for the session of this moment: row level security then
 * refuses the request when another account replaced it.
 */
async function saveProfile(
  client: SupabaseClient,
  values: { garage_name: string; phone?: string | null },
  userId: string,
): Promise<Answer> {
  const refused = await checkSession(client)
  if (refused) return refused

  const { data, error, status } = await client
    .from('garage_profiles')
    .update(values)
    .eq('user_id', userId)
    .select('id')
  if (error) {
    // Only the code: the text of the server may repeat the name or the phone.
    return status === 0
      ? { result: 'network' }
      : { result: 'unexpected', detail: `${status} ${error.code}`.trim() }
  }
  return data.length === 1 ? { result: 'accepted' } : { result: 'unexpected', detail: 'no profile' }
}

export const saveGarageName = (client: SupabaseClient, name: string, userId: string) =>
  saveProfile(client, { garage_name: name }, userId)

/** The phone is already normalized, or null. */
export const saveGarageProfile = (
  client: SupabaseClient,
  { garageName, phone }: { garageName: string; phone: string | null },
  userId: string,
) => saveProfile(client, { garage_name: garageName, phone }, userId)

export type LogoAnswer =
  | { result: 'accepted'; path: string }
  /** Not a PNG or JPG image of 2 MB at most. */
  | { result: 'refused' }
  | (Answer & { result: Refusal })

/**
 * Sends the logo to the function `garage-logo`, which stores it and points the profile to it. For the
 * user that the page asked: the function refuses when another account replaced the session.
 */
export async function uploadGarageLogo(
  client: SupabaseClient,
  file: File,
  userId: string,
): Promise<LogoAnswer> {
  if (!LOGO_TYPES.includes(file.type) || file.size > MAX_LOGO_BYTES) return { result: 'refused' }
  const refused = await checkSession(client)
  if (refused) return refused

  const { data, error } = await client.functions.invoke<{ path?: unknown }>('garage-logo', {
    body: file,
    headers: { 'X-Garage-Owner': userId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const status = (error.context as Response).status
    if (status === 413 || status === 415) return { result: 'refused' }
    // The function answers only a code: no name, path or token.
    return { result: 'unexpected', detail: `logo ${status}` }
  }
  if (error) return { result: 'unexpected', detail: 'logo relay' }
  return typeof data?.path === 'string'
    ? { result: 'accepted', path: data.path }
    : { result: 'unexpected', detail: 'logo without path' }
}

/** A short-lived address of the logo, or nothing: the page then shows the placeholder. */
export async function signLogo(client: SupabaseClient, path: string): Promise<string | undefined> {
  try {
    const { data } = await client.storage
      .from(LOGO_BUCKET)
      .createSignedUrl(path, SIGNED_URL_SECONDS)
    return data?.signedUrl ?? undefined
  } catch {
    return undefined
  }
}
