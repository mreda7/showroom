import { isAuthError, isAuthSessionMissingError, type SupabaseClient } from '@supabase/supabase-js'

import type { Campaign } from '@/lib/campaign'

/** Why the server refused. Whatever depends on the account is `accepted` instead. */
export type Refusal =
  | 'disposable_email'
  | 'invalid_email'
  | 'weak_password'
  | 'same_password'
  | 'login_refused'
  | 'invalid_link'
  | 'rate_limit'
  | 'network'
  | 'unexpected'

export interface Answer {
  result: 'accepted' | Refusal
  /** For the error report of an unexpected answer. It never holds the text of the server. */
  detail?: string
}

/** Answers that only an existing account, or the address itself, can cause. */
const ACCOUNT_CODES = new Set([
  'user_already_exists',
  'email_exists',
  'over_email_send_rate_limit',
  'email_address_not_authorized',
])
/** The server only sends an email to some accounts, and has no code for this failure. */
const SENDING_FAILURE = /^Error sending \w+ email/i

const REFUSALS: Record<string, Refusal> = {
  weak_password: 'weak_password',
  same_password: 'same_password',
  // One answer for all: each of these codes tells something about the account.
  invalid_credentials: 'login_refused',
  email_not_confirmed: 'login_refused',
  user_banned: 'login_refused',
  email_address_invalid: 'invalid_email',
  over_request_rate_limit: 'rate_limit',
}

function readError(error: unknown): Answer {
  if (!isAuthError(error)) return { result: 'unexpected', detail: 'not an answer of the server' }
  const { code = '', message, status } = error
  // The client gives this status to a request without answer.
  if (status === 0) return { result: 'network' }
  // The key of the hook `refuse_disposable_email`.
  if (message === 'disposable_email_domain') return { result: 'disposable_email' }
  const result = REFUSALS[code]
  return result ? { result } : { result: 'unexpected', detail: `${status} ${code}`.trim() }
}

async function ask(request: () => Promise<{ error: unknown }>): Promise<unknown> {
  try {
    return (await request()).error
  } catch (error) {
    return error
  }
}

/** Sends an email when the address allows it, and never tells whether it did. */
async function askForEmail(request: () => Promise<{ error: unknown }>): Promise<Answer> {
  const error = await ask(request)
  if (!error) return { result: 'accepted' }
  if (
    isAuthError(error) &&
    (ACCOUNT_CODES.has(error.code ?? '') || SENDING_FAILURE.test(error.message))
  ) {
    return { result: 'accepted' }
  }
  return readError(error)
}

async function openLink(
  client: SupabaseClient,
  tokenHash: string,
  type: 'email' | 'recovery',
): Promise<Answer> {
  const error = await ask(() => client.auth.verifyOtp({ token_hash: tokenHash, type }))
  if (!error) return { result: 'accepted' }
  const answer = readError(error)
  const isRefused = isAuthError(error) && error.status !== undefined && error.status < 500
  return answer.result === 'unexpected' && isRefused ? { result: 'invalid_link' } : answer
}

const confirmationPage = (origin: string) => `${origin}/confirmation`

interface SignUpFields {
  garageName: string
  email: string
  password: string
  /** Stored with the account by the server. */
  campaign?: Campaign
}

/** Never reads the user of the answer: it differs when the address already has an account. */
export function signUp(
  client: SupabaseClient,
  { garageName, email, password, campaign }: SignUpFields,
  origin: string,
): Promise<Answer> {
  const data = campaign ? { garage_name: garageName, utm: campaign } : { garage_name: garageName }
  return askForEmail(() =>
    client.auth.signUp({
      email,
      password,
      options: { data, emailRedirectTo: confirmationPage(origin) },
    }),
  )
}

/**
 * After a first sign-in with Google: the server stores the campaign with the account, if the account
 * has none and is less than an hour old. The server merges the metadata. Best effort: a failure is
 * ignored, and never reported, as the report would hold the values.
 */
export async function sendCampaign(client: SupabaseClient, campaign: Campaign): Promise<void> {
  await ask(() => client.auth.updateUser({ data: { utm: campaign } }))
}

export function resendConfirmation(
  client: SupabaseClient,
  email: string,
  origin: string,
): Promise<Answer> {
  return askForEmail(() =>
    client.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: confirmationPage(origin) },
    }),
  )
}

/**
 * Confirms the address, then closes the session that the server opened: someone else may have chosen
 * the password of this account.
 */
export async function confirmEmail(client: SupabaseClient, tokenHash: string): Promise<Answer> {
  const answer = await openLink(client, tokenHash, 'email')
  // The address is confirmed even when this fails, and the client keeps no session.
  if (answer.result === 'accepted') await ask(() => client.auth.signOut({ scope: 'local' }))
  return answer
}

export async function logIn(
  client: SupabaseClient,
  credentials: { email: string; password: string },
): Promise<Answer> {
  const error = await ask(() => client.auth.signInWithPassword(credentials))
  return error ? readError(error) : { result: 'accepted' }
}

/** Signs this device out, even when the server does not answer. */
export async function logOut(client: SupabaseClient): Promise<void> {
  await ask(() => client.auth.signOut({ scope: 'local' }))
}

export function askForRecovery(
  client: SupabaseClient,
  email: string,
  origin: string,
): Promise<Answer> {
  return askForEmail(() =>
    client.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/nouveau-mot-de-passe` }),
  )
}

/** Opens a session, which the application limits to the choice of a new password. */
export const openRecovery = (client: SupabaseClient, tokenHash: string) =>
  openLink(client, tokenHash, 'recovery')

/** The session of the recovery is closed, or too old to change the password. */
const isRecoveryOver = (error: unknown) =>
  isAuthSessionMissingError(error) ||
  (isAuthError(error) &&
    /^(?:reauthentication_needed|session_not_found|session_expired|user_not_found|bad_jwt|refresh_token_not_found|refresh_token_already_used)$/.test(
      error.code ?? '',
    ))

/**
 * Only for the user of the recovery: another account may have replaced the session meanwhile.
 *
 * The server closes the other sessions itself when the password changes: someone else may have opened
 * them. A request for it from here could reach the sessions of an account that came next.
 */
export async function changePassword(
  client: SupabaseClient,
  password: string,
  userId: string,
): Promise<Answer> {
  const { data, error: sessionError } = await client.auth.getSession()
  // Already tried for half a minute: the request below would wait as long again.
  if (isAuthError(sessionError) && sessionError.status === 0) return { result: 'network' }
  // Without a session, the request below gives the reason.
  if (data.session && data.session.user.id !== userId) {
    return { result: 'unexpected', detail: 'another session' }
  }
  const error = await ask(() => client.auth.updateUser({ password }))
  if (!error) return { result: 'accepted' }
  return isRecoveryOver(error) ? { result: 'invalid_link' } : readError(error)
}
