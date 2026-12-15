// Upload of a garage logo. The bucket only checks the type that the client declares, so this function
// reads the real type from the first bytes, then writes the file and the profile with the service role.
// The path is fixed, `<user id>/logo`: the client cannot choose it. The client names the user that chose
// the file: if another account replaced the session meanwhile, the function refuses instead of
// overwriting the logo of that account.

export const MAX_BYTES = 2_097_152

export type ImageType = 'image/png' | 'image/jpeg'

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** Writes the file at the path, replacing the old one, then points the profile to it. */
  saveLogo(userId: string, path: string, bytes: Uint8Array, type: ImageType): Promise<void>
}

const SIGNATURES: [ImageType, number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
]

// Bearer tokens only, no cookies: any origin may call.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

type ErrorCode =
  | 'unauthorized'
  | 'wrong_user'
  | 'method_not_allowed'
  | 'too_large'
  | 'unsupported_type'
  | 'unexpected'

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, path, token or byte of the file. */
function fail(error: ErrorCode, status: number): Response {
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

export function detectType(bytes: Uint8Array): ImageType | null {
  const found = SIGNATURES.find(([, signature]) =>
    signature.every((byte, index) => bytes[index] === byte),
  )
  return found ? found[0] : null
}

/** The body, or null as soon as it holds more than `max` bytes, whatever length it declares. */
export async function readAtMost(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(max)
  let length = 0
  if (!body) return bytes.subarray(0, 0)
  const reader = body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return bytes.subarray(0, length)
    if (length + value.length > max) {
      await reader.cancel()
      return null
    }
    bytes.set(value, length)
    length += value.length
  }
}

export async function handleLogo(request: Request, store: Store): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed', 405)

  try {
    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized', 401)
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user', 409)

    const bytes = await readAtMost(request.body, MAX_BYTES)
    if (!bytes) return fail('too_large', 413)
    const type = detectType(bytes)
    if (!type) return fail('unsupported_type', 415)

    const path = `${userId}/logo`
    await store.saveLogo(userId, path, bytes, type)
    return json({ path }, 200)
  } catch {
    // The error may name the user or the path: it is not logged.
    return fail('unexpected', 500)
  }
}
