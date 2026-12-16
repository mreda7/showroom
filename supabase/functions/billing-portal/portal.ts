// Opens the Stripe customer portal of the user: card, invoices and cancellation. The client sends only
// `{}`: the customer comes from the garage profile, and the return URL from the `Origin` header.

import type { Portal } from '../_shared/payments.ts'
import { originAllowed } from '../checkout/checkout.ts'

/** What the function needs from Supabase, so that this file holds only the rules. */
export interface Store {
  /** The ID of the user of this access token, or null when the session is not valid. */
  findUser(token: string): Promise<string | null>
  /** From the account itself, never from the token. */
  isVerified(userId: string): Promise<boolean>
  /** Null when the user has no garage profile. */
  customerOf(userId: string): Promise<{ customer: string | null } | null>
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info, x-garage-owner',
}

/** Every provider call is cut here, whatever the provider does. */
const PROVIDER_TIMEOUT_MS = 10_000

const STATUS = {
  invalid_input: 400,
  unauthorized: 401,
  unverified: 403,
  origin_not_allowed: 403,
  method_not_allowed: 405,
  no_customer: 409,
  no_profile: 409,
  wrong_user: 409,
  unexpected: 500,
  payments_unavailable: 503,
} as const

type ErrorCode = keyof typeof STATUS

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Logs only the code and the status: no user, customer, portal URL or Stripe message. */
function fail(error: ErrorCode): Response {
  const status = STATUS[error]
  console.error(JSON.stringify({ error, status }))
  return json({ error }, status)
}

/** A provider error, kept apart from the errors of the store. */
class ProviderFailed extends Error {}

/** Runs a provider call within the timeout; any failure becomes `ProviderFailed`. */
async function provider<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ProviderFailed()), PROVIDER_TIMEOUT_MS)
  })
  try {
    return await Promise.race([run(), timeout])
  } catch {
    throw new ProviderFailed()
  } finally {
    clearTimeout(timer)
  }
}

/** Whether the body is exactly `{}`. */
async function emptyBody(request: Request): Promise<boolean> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return false
  }
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).length === 0
  )
}

export async function handlePortal(
  request: Request,
  store: Store,
  portal: Portal | null,
  get: (name: string) => string | undefined,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return fail('method_not_allowed')

  try {
    const origin = request.headers.get('Origin')
    if (!origin || !originAllowed(origin, get('APP_ORIGINS'))) return fail('origin_not_allowed')

    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
    const userId = token ? await store.findUser(token) : null
    if (!userId) return fail('unauthorized')
    const owner = request.headers.get('X-Garage-Owner')
    if (owner !== null && owner !== userId) return fail('wrong_user')
    if (!(await emptyBody(request))) return fail('invalid_input')

    if (!(await store.isVerified(userId))) return fail('unverified')
    const profile = await store.customerOf(userId)
    if (!profile) return fail('no_profile')
    const customer = profile.customer
    if (!customer) return fail('no_customer')
    if (!portal) return fail('payments_unavailable')

    const url = await provider(() => portal.open(customer, `${origin}/vehicules`))
    return json({ url }, 200)
  } catch (error) {
    if (error instanceof ProviderFailed) return fail('payments_unavailable')
    // The error may name the user or the customer: it is not logged.
    return fail('unexpected')
  }
}
