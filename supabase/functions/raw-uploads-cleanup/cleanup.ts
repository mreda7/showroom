// Deletes the photos that are no longer needed, in three buckets: in raw-uploads, the photos that no
// vehicle uses 24 hours after their upload and the originals of expired vehicles; in showroom-outputs,
// the outputs of expired, failed and deleted vehicles; in demo, the files older than 24 hours. The
// database lists them. The
// job `raw-uploads-cleanup` of pg_cron calls this function every hour with a secret of its own: it sends
// no Supabase key. One run deletes at most the 1000 oldest files of each bucket; a failed run is resumed
// by the next one.

/** Files removed by one call to Storage. */
export const BATCH_SIZE = 100

/** One bucket, as the function needs it from Supabase, so that this file holds only the rules. */
export interface Store {
  /** Paths to delete, the oldest first. */
  listExpired(): Promise<string[]>
  /** Removes the files and returns how many were removed. */
  remove(paths: string[]): Promise<number>
}

type ErrorCode = 'unauthorized' | 'method_not_allowed' | 'unexpected'

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no path or user. */
function fail(error: ErrorCode, status: number): Response {
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

const encoder = new TextEncoder()

/** Compares the digests, so that the time depends on neither the length nor the content. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
  const [a, b] = await Promise.all([digest(given), digest(expected)])
  let diff = 0
  a.forEach((byte, index) => (diff |= byte ^ (b[index] ?? 0)))
  return diff === 0
}

/**
 * Empties each bucket in turn, in batches. `secret` is RAW_UPLOADS_CLEANUP_SECRET: empty, it refuses
 * every call. The body of the request is ignored.
 */
export async function handleCleanup(
  request: Request,
  stores: readonly Store[],
  secret: string,
): Promise<Response> {
  if (request.method !== 'POST') return fail('method_not_allowed', 405)
  const given = request.headers.get('X-Cleanup-Secret') ?? ''
  if (!secret || !(await sameSecret(given, secret))) return fail('unauthorized', 401)

  try {
    let deleted = 0
    for (const store of stores) {
      const paths = await store.listExpired()
      for (let start = 0; start < paths.length; start += BATCH_SIZE) {
        deleted += await store.remove(paths.slice(start, start + BATCH_SIZE))
      }
    }
    console.log(JSON.stringify({ deleted }))
    return json({ deleted }, 200)
  } catch {
    // The error may name a path, so a user: it is not logged.
    return fail('unexpected', 500)
  }
}
