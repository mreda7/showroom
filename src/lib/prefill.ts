import type { SupabaseClient } from '@supabase/supabase-js'

/** The client gives up after this time: the pre-fill is a bonus and never holds the form. */
export const PREFILL_TIMEOUT_MS = 5000

/**
 * Asks the function `prefill-vehicle` for the make and model of the photo at `path`. Any failure,
 * refusal or abort is `null`: the caller shows nothing. Nothing is logged, neither the path nor the answer.
 */
export async function requestPrefill(
  client: SupabaseClient,
  { userId, draftId, path }: { userId: string; draftId: string; path: string },
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const { data, error } = await client.functions.invoke<{
      suggestion?: { make_model?: unknown } | null
    }>('prefill-vehicle', {
      body: { draft_id: draftId, path },
      headers: { 'X-Garage-Owner': userId },
      signal,
    })
    if (error) return null
    const makeModel = data?.suggestion?.make_model
    return typeof makeModel === 'string' && makeModel.trim() ? makeModel.trim() : null
  } catch {
    return null
  }
}
