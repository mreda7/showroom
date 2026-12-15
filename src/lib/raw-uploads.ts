import {
  FunctionsFetchError,
  FunctionsHttpError,
  StorageApiError,
  type SupabaseClient,
} from '@supabase/supabase-js'

const BUCKET = 'raw-uploads'

export type RawUploadAnswer =
  | { result: 'accepted'; path: string }
  /** The server read another type, a size over 1024 px or metadata: sending it again fails too. */
  | { result: 'refused' }
  /** The uploads of the last 24 hours reached their cap. */
  | { result: 'quota' }
  | { result: 'network' }
  | { result: 'unexpected'; detail: string }

/**
 * Sends a prepared photo to the function `raw-upload`, which stores it at
 * `<user id>/<draft id>/<photo id>`. Sending the same photo ID again replaces the file, so a retry
 * never counts twice. For the user that the page asked: the function refuses another session.
 */
export async function uploadRawPhoto(
  client: SupabaseClient,
  blob: Blob,
  { userId, draftId, photoId }: { userId: string; draftId: string; photoId: string },
): Promise<RawUploadAnswer> {
  const { data, error } = await client.functions.invoke<{ path?: unknown }>('raw-upload', {
    body: blob,
    headers: { 'X-Garage-Owner': userId, 'X-Draft-Id': draftId, 'X-Photo-Id': photoId },
  })
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const status = (error.context as Response).status
    if (status === 413 || status === 415 || status === 422) return { result: 'refused' }
    if (status === 429) return { result: 'quota' }
    // The function answers only a code: no name, path or token.
    return { result: 'unexpected', detail: `raw upload ${status}` }
  }
  if (error) return { result: 'unexpected', detail: 'raw upload relay' }
  return typeof data?.path === 'string'
    ? { result: 'accepted', path: data.path }
    : { result: 'unexpected', detail: 'raw upload without path' }
}

/** Deletes a stored photo. A failure is silent: the cleanup of old uploads removes it later. */
export async function deleteRawPhoto(client: SupabaseClient, path: string): Promise<void> {
  try {
    await client.storage.from(BUCKET).remove([path])
  } catch {
    // Nothing to tell the user: the photo is already gone from the screen.
  }
}

/** Long enough to load the thumbnail, short enough to be useless once copied. */
const SIGNED_URL_SECONDS = 60

export type SignedRawPhoto =
  | { result: 'signed'; url: string }
  /** Storage answers that the object does not exist: the cleanup of old uploads removed it. */
  | { result: 'gone' }
  /** Any other failure (network, server, session): the photo may still exist. */
  | { result: 'unreachable' }

/** A short-lived address of a stored photo, or why there is none. */
export async function signRawPhoto(client: SupabaseClient, path: string): Promise<SignedRawPhoto> {
  try {
    const { data, error } = await client.storage
      .from(BUCKET)
      .createSignedUrl(path, SIGNED_URL_SECONDS)
    if (data?.signedUrl) return { result: 'signed', url: data.signedUrl }
    // Storage answers a missing object with the code 404, in the body or as the status.
    if (error instanceof StorageApiError && (error.status === 404 || error.statusCode === '404')) {
      return { result: 'gone' }
    }
    return { result: 'unreachable' }
  } catch {
    return { result: 'unreachable' }
  }
}
