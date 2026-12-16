import type { SupabaseClient } from '@supabase/supabase-js'

export interface Credits {
  balance: number
  trial: number
  subscription: number
  purchase: number
}

const NONE: Credits = { balance: 0, trial: 0, subscription: 0, purchase: 0 }

/** Called with the status and the code of a refused read: the text of the server may hold data. */
export type OnRefused = (detail: string) => void

/** `network` when no answer came; otherwise `unreadable`, told to `onRefused`. */
export function readFailure(status: number, code: string | undefined, onRefused?: OnRefused) {
  // The client gives this status to a request without answer.
  if (status === 0) return 'network'
  onRefused?.(`${String(status)} ${code ?? ''}`.trim())
  return 'unreadable'
}

/** The credits of the signed-in user. Row level security picks the row; no row is 0 everywhere. */
export async function readBalance(
  client: SupabaseClient,
  onRefused?: OnRefused,
): Promise<Credits | 'network' | 'unreadable'> {
  // No retry: the card offers to read again.
  const { data, error, status } = await client
    .from('credit_balances')
    .select('balance,trial,subscription,purchase')
    .retry(false)
    .overrideTypes<Credits[], { merge: false }>()
  if (error) return readFailure(status, error.code, onRefused)
  return data[0] ?? NONE
}

/** Only the free trial: no paid credit yet. */
export const isTrial = ({ subscription, purchase }: Credits) => subscription <= 0 && purchase <= 0
