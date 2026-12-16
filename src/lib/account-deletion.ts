import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import { explain } from '@/lib/account-messages'

export interface AccountDeletionAnswer {
  result: 'accepted' | 'reauthenticate' | 'processing' | 'payments' | 'network' | 'unexpected'
  /** Only for an unexpected answer: the status, never an id. */
  detail?: string
}

export const REAUTHENTICATE = 'Pour supprimer votre compte, reconnectez-vous.'
const PROCESSING = 'Un véhicule est encore en préparation. Réessayez une fois le pack terminé.'
const PAYMENTS = 'Le paiement est momentanément indisponible. Réessayez plus tard.'

/** The code of an error answer of the function, or nothing. */
async function errorCode(response: Response): Promise<unknown> {
  try {
    return ((await response.json()) as { error?: unknown }).error
  } catch {
    return undefined
  }
}

/**
 * Deletes the account of the session with the function `delete-account`. For the user that the page
 * asked: the function refuses when another account replaced the session meanwhile.
 */
export async function deleteAccount(
  client: SupabaseClient,
  userId: string,
): Promise<AccountDeletionAnswer> {
  const { data, error } = await client.functions.invoke<{ deleted?: unknown }>('delete-account', {
    method: 'POST',
    headers: { 'X-Garage-Owner': userId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    const { status } = response
    if (status === 403) return { result: 'reauthenticate' }
    if (status === 409 && (await errorCode(response)) === 'processing') {
      return { result: 'processing' }
    }
    if (status === 503 && (await errorCode(response)) === 'payments_unavailable') {
      return { result: 'payments' }
    }
    return { result: 'unexpected', detail: `delete account ${status}` }
  }
  if (error) return { result: 'unexpected', detail: 'delete account relay' }
  return data?.deleted === true
    ? { result: 'accepted' }
    : { result: 'unexpected', detail: 'delete account body' }
}

/** The message of a refusal. Only an unexpected answer is reported. */
export function explainAccountDeletion({
  result,
  detail,
}: AccountDeletionAnswer): string | undefined {
  if (result === 'accepted') return undefined
  if (result === 'reauthenticate') return REAUTHENTICATE
  if (result === 'processing') return PROCESSING
  if (result === 'payments') return PAYMENTS
  return explain({ result, detail })
}
