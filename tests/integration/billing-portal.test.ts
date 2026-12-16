import { createClient, FunctionsHttpError } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { choosePortal, type Portal } from '../../supabase/functions/_shared/payments.ts'
import { handlePortal, type Store } from '../../supabase/functions/billing-portal/portal.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { newTestEmail } from './support/sweep'

const FUNCTION = 'billing-portal'
const ORIGIN = 'http://127.0.0.1:4173'
const STRIPE = 'https://api.stripe.com/v1'
const CONFIGURATION = 'bpc_test_portal'
const PORTAL_URL = 'https://billing.stripe.com/p/session/test_portal'
const ENV: Record<string, string> = { APP_ORIGINS: `${ORIGIN},https://showroom-*-team.vercel.app` }
const STRIPE_ENV: Record<string, string> = {
  ...ENV,
  STRIPE_SECRET_KEY: 'sk_test_not_a_real_key', // gitleaks:allow
  STRIPE_MODE: 'test',
  STRIPE_PORTAL_CONFIGURATION: CONFIGURATION,
}
const get = (name: string) => ENV[name]

interface User {
  id: string
  token: string
}

let db: Client
let actors: TestActors
const extraUsers: string[] = []

async function newUser({ verified = true, customer = true } = {}): Promise<User> {
  const { apiUrl, publishableKey } = inject('stack')
  const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
  const created = await actors.admin.auth.admin.createUser({ ...credentials, email_confirm: true })
  if (created.error) throw created.error
  const { id } = created.data.user
  extraUsers.push(id)
  const client = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await client.auth.signInWithPassword(credentials)
  if (error) throw error
  if (!verified) {
    // The token still says verified; the account does not.
    await db.query('update auth.users set email_confirmed_at = null where id = $1', [id])
  }
  if (customer) {
    await db.query('update public.garage_profiles set stripe_customer_id = $1 where user_id = $2', [
      customerId(id),
      id,
    ])
  }
  return { id, token: data.session.access_token }
}

const customerId = (userId: string) => `cus_test_${userId.replaceAll('-', '')}`

/** The store of the function, on the real database, through the service role as index.ts. */
const store: Store = {
  async findUser(token) {
    const { data, error } = await actors.admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async isVerified(userId) {
    const { data, error } = await actors.admin.auth.admin.getUserById(userId)
    if (error) throw error
    return Boolean(data.user.email_confirmed_at)
  },
  async customerOf(userId) {
    const { data, error } = await actors.admin
      .from('garage_profiles')
      .select('stripe_customer_id')
      .eq('user_id', userId)
      .maybeSingle<{ stripe_customer_id: string | null }>()
    if (error) throw error
    return data ? { customer: data.stripe_customer_id } : null
  },
}

/** A portal that records its calls. */
function fakePortal(open?: Portal['open']) {
  const calls: { customer: string; returnUrl: string }[] = []
  const portal: Portal = {
    async open(customer, returnUrl) {
      calls.push({ customer, returnUrl })
      return open ? open(customer, returnUrl) : PORTAL_URL
    },
  }
  return { portal, calls }
}

interface StripeCall {
  method: string
  path: string
  headers: Headers
  body: URLSearchParams
}

/** Stripe behind the real client: only the network is fake. Any other host goes through. */
function fakeStripe(answer: () => Response = () => Response.json({ url: PORTAL_URL })) {
  const original = globalThis.fetch
  const calls: StripeCall[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!url.href.startsWith(STRIPE)) return original(input, init)
    calls.push({
      method: init.method ?? 'GET',
      path: url.pathname.replace('/v1', ''),
      headers: new Headers(init.headers),
      body: new URLSearchParams(typeof init.body === 'string' ? init.body : ''),
    })
    return answer()
  })
  return calls
}

function request(
  user: User | null,
  {
    body = {} as unknown,
    origin = ORIGIN as string | null,
    method = 'POST',
    headers = {} as Record<string, string>,
  } = {},
): Request {
  const all: Record<string, string> = { 'Content-Type': 'application/json', ...headers }
  if (user) all.Authorization = `Bearer ${user.token}`
  if (origin) all.Origin = origin
  return new Request(`https://functions.example.test/${FUNCTION}`, {
    method,
    headers: all,
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  })
}

async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as unknown }
}

async function open(
  user: User | null,
  portal: Portal | null,
  options: Parameters<typeof request>[1] = {},
  env: (name: string) => string | undefined = get,
) {
  return answer(await handlePortal(request(user, options), store, portal, env))
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('the six criteria of the ticket', () => {
  test('1. a verified owner with a customer: 200, the portal of this customer', async () => {
    const user = await newUser()
    const { portal, calls } = fakePortal()

    expect(await open(user, portal)).toEqual({ status: 200, body: { url: PORTAL_URL } })
    expect(calls).toEqual([{ customer: customerId(user.id), returnUrl: `${ORIGIN}/vehicules` }])
  })

  test('1. the Stripe call carries the customer, the return URL and the configuration', async () => {
    const user = await newUser()
    const calls = fakeStripe()
    const env = (name: string) => STRIPE_ENV[name]

    expect(await open(user, choosePortal(env), {}, env)).toEqual({
      status: 200,
      body: { url: PORTAL_URL },
    })
    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call?.method).toBe('POST')
    expect(call?.path).toBe('/billing_portal/sessions')
    expect(call?.headers.get('Authorization')).toBe(`Bearer ${STRIPE_ENV.STRIPE_SECRET_KEY}`)
    expect(Object.fromEntries(call?.body ?? [])).toEqual({
      customer: customerId(user.id),
      return_url: `${ORIGIN}/vehicules`,
      configuration: CONFIGURATION,
    })
  })

  test('2. no customer: 409 no_customer, and no portal', async () => {
    const user = await newUser({ customer: false })
    const { portal, calls } = fakePortal()

    expect(await open(user, portal)).toEqual({ status: 409, body: { error: 'no_customer' } })
    expect(calls).toEqual([])
  })

  test('3. a foreign or missing origin: 403 origin_not_allowed', async () => {
    const user = await newUser()
    const { portal, calls } = fakePortal()

    for (const origin of [
      'https://evil.example.test',
      'https://showroom-a.b-team.vercel.app',
      null,
    ]) {
      expect(await open(user, portal, { origin })).toEqual({
        status: 403,
        body: { error: 'origin_not_allowed' },
      })
    }
    expect(calls).toEqual([])
  })

  test('3. a preview origin matches its pattern, and is the return URL', async () => {
    const user = await newUser()
    const { portal, calls } = fakePortal()
    const origin = 'https://showroom-git-feature-1-team.vercel.app'

    expect((await open(user, portal, { origin })).status).toBe(200)
    expect(calls[0]?.returnUrl).toBe(`${origin}/vehicules`)
  })

  test('4. an X-Garage-Owner of another user: 409 wrong_user', async () => {
    const user = await newUser()
    const other = await newUser()
    const { portal, calls } = fakePortal()

    expect(await open(user, portal, { headers: { 'X-Garage-Owner': other.id } })).toEqual({
      status: 409,
      body: { error: 'wrong_user' },
    })
    expect(calls).toEqual([])
  })

  test('5. user B never opens the portal of user A', async () => {
    const userA = await newUser()
    const userB = await newUser()
    const withoutCustomer = await newUser({ customer: false })
    const { portal, calls } = fakePortal()

    // B names A: refused.
    expect(await open(userB, portal, { headers: { 'X-Garage-Owner': userA.id } })).toEqual({
      status: 409,
      body: { error: 'wrong_user' },
    })
    // B asks for a customer in the body: refused, the client never chooses it.
    expect(await open(userB, portal, { body: { customer: customerId(userA.id) } })).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    })
    // A user without a customer never falls back on another one.
    expect((await open(withoutCustomer, portal)).status).toBe(409)
    // B gets the portal of B.
    expect((await open(userB, portal, { headers: { 'X-Garage-Owner': userB.id } })).status).toBe(
      200,
    )
    expect(calls.map(({ customer }) => customer)).toEqual([customerId(userB.id)])
  })

  test.each([
    ['a Stripe error', () => new Response('{"error":{"message":"cus_secret"}}', { status: 400 })],
    ['a Stripe answer without a URL', () => Response.json({ id: 'bps_test' })],
  ])('6. %s: 503 payments_unavailable, reported without its body', async (_name, reply) => {
    const user = await newUser()
    fakeStripe(reply)
    const env = (name: string) => STRIPE_ENV[name]
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await open(user, choosePortal(env), {}, env)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(logs.mock.calls).toEqual([
      [JSON.stringify({ error: 'payments_unavailable', status: 503 })],
    ])
  })

  test('6. a portal that does not answer within 10 s: 503 payments_unavailable', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake: Store = {
      findUser: async (token) => (token === 'token-a' ? 'user-a' : null),
      isVerified: async () => true,
      customerOf: async () => ({ customer: 'cus_test_a' }),
    }
    const { portal, calls } = fakePortal(() => new Promise<string>(() => {}))
    const user = { id: 'user-a', token: 'token-a' }
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const pending = handlePortal(request(user), fake, portal, get)
    // The body is read on real time: wait until the portal is called.
    while (calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(9_999)
    let settled = false
    void pending.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(await answer(await pending)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
  })

  test('6. no portal configuration: no provider, so 503 payments_unavailable', async () => {
    const user = await newUser()
    const env = (name: string) =>
      name === 'STRIPE_PORTAL_CONFIGURATION' ? undefined : STRIPE_ENV[name]
    const calls = fakeStripe()

    expect(choosePortal(env)).toBeNull()
    expect(await open(user, choosePortal(env), {}, env)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(calls).toEqual([])
  })
})

describe('the other answers', () => {
  test('the logs never hold the portal URL nor the customer', async () => {
    const user = await newUser()
    const { portal } = fakePortal()
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
    const info = vi.spyOn(console, 'log').mockImplementation(() => {})

    expect((await open(user, portal)).status).toBe(200)
    expect((await open(user, null)).status).toBe(503)

    const written = JSON.stringify([...logs.mock.calls, ...info.mock.calls])
    expect(written).not.toContain(PORTAL_URL)
    expect(written).not.toContain(customerId(user.id))
  })

  test.each([
    ['an extra key', { customer: 'cus_test_other' }],
    ['a return URL', { return_url: 'https://evil.example.test' }],
    ['an array', [{}]],
    ['null', null],
  ])('a body with %s: 400 invalid_input', async (_name, body) => {
    const user = await newUser()
    const { portal, calls } = fakePortal()

    expect(await open(user, portal, { body })).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    })
    expect(calls).toEqual([])
  })

  test('no token or an invalid token: 401 unauthorized', async () => {
    const { portal } = fakePortal()

    expect(await open(null, portal)).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect(await open({ id: '', token: 'not-a-token' }, portal)).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
  })

  test('an unverified account: 403 unverified, read from the account', async () => {
    const user = await newUser({ verified: false })
    const { portal, calls } = fakePortal()

    expect(await open(user, portal)).toEqual({ status: 403, body: { error: 'unverified' } })
    expect(calls).toEqual([])
  })

  test('no garage profile: 409 no_profile', async () => {
    const user = await newUser()
    await db.query('delete from public.garage_profiles where user_id = $1', [user.id])
    const { portal } = fakePortal()

    expect(await open(user, portal)).toEqual({ status: 409, body: { error: 'no_profile' } })
  })

  test('another method: 405, and OPTIONS answers the preflight', async () => {
    const user = await newUser()
    const { portal } = fakePortal()

    expect(await open(user, portal, { method: 'GET' })).toEqual({
      status: 405,
      body: { error: 'method_not_allowed' },
    })
    const options = await handlePortal(request(null, { method: 'OPTIONS' }), store, portal, get)
    expect(options.status).toBe(204)
  })
})

describe('the local function, with the simulated provider', () => {
  test('answers a simulated portal URL of the app', async () => {
    const { apiUrl, publishableKey } = inject('stack')
    const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
    const created = await actors.admin.auth.admin.createUser({
      ...credentials,
      email_confirm: true,
    })
    if (created.error) throw created.error
    const { id } = created.data.user
    extraUsers.push(id)
    await db.query('update public.garage_profiles set stripe_customer_id = $1 where user_id = $2', [
      `cus_sim_${id.replaceAll('-', '')}`,
      id,
    ])
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const signIn = await client.auth.signInWithPassword(credentials)
    if (signIn.error) throw signIn.error

    const { data, error } = await client.functions.invoke<{ url: string }>(FUNCTION, {
      body: {},
      headers: { Origin: ORIGIN, 'X-Garage-Owner': id },
    })
    if (error instanceof FunctionsHttpError) {
      throw new Error(`status ${(error.context as Response).status}`)
    }
    if (error) throw error

    expect(data).toEqual({ url: `${ORIGIN}/vehicules?portail=simule` })
  })
})
