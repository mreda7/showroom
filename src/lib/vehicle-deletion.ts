import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import { explain } from '@/lib/account-messages'

export interface DeletionAnswer {
  result: 'accepted' | 'processing' | 'network' | 'unexpected'
  /** Only for an unexpected answer: the status, never an id or a path. */
  detail?: string
}

const PROCESSING = 'Ce véhicule est encore en préparation. Réessayez une fois le pack terminé.'

/**
 * Deletes a vehicle of the session with the function `delete-vehicle`. A vehicle already gone, 404,
 * counts as deleted: a second click, or another tab, reached the same end.
 */
export async function deleteVehicle(
  client: SupabaseClient,
  vehicleId: string,
): Promise<DeletionAnswer> {
  const { data, error } = await client.functions.invoke<{ deleted?: unknown }>('delete-vehicle', {
    body: { vehicleId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const status = (error.context as Response).status
    if (status === 404) return { result: 'accepted' }
    if (status === 409) return { result: 'processing' }
    return { result: 'unexpected', detail: `delete vehicle ${status}` }
  }
  if (error) return { result: 'unexpected', detail: 'delete vehicle relay' }
  return data?.deleted === vehicleId
    ? { result: 'accepted' }
    : { result: 'unexpected', detail: 'delete vehicle body' }
}

/** The message of a refusal. Only an unexpected answer is reported. */
export function explainDeletion({ result, detail }: DeletionAnswer): string | undefined {
  if (result === 'accepted') return undefined
  if (result === 'processing') return PROCESSING
  return explain({ result, detail })
}
