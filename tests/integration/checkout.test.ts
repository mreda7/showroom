import { createClient, FunctionsHttpError } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'

import {
  choosePayments,
  type Payments,
  type SessionRequest,
} from '../../supabase/functions/_shared/payments.ts'
import {
  handleCheckout,
  Refused,
  type Reservation,
  type Store,
} from '../../supabase/functions/checkout/checkout.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { newTestEmail } from './support/sweep'

const FUNCTION = 'checkout'
const ORIGIN = 'http://127.0.0.1:4173'
const ENV: Record<string, string> = {
  APP_ORIGINS: `${ORIGIN},https://showroom-*-team.vercel.app`,
}
const get = (name: string) => ENV[name]

interface User {
  id: string
  token: string
}

interface CheckoutRow {
  id: string
  offer: string
  credits: number
  stripe_session_id: string | null
  status: string
}

let db: Client
let actors: TestActors
const extraUsers: string[] = []

async function newUser({ verified = true } = {}): Promise<User> {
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
  return { id, token: data.session.access_token }
}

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
  async saveCustomer(userId, customer) {
    const { error } = await actors.admin
      .from('garage_profiles')
      .update({ stripe_customer_id: customer })
      .eq('user_id', userId)
      .is('stripe_customer_id', null)
    if (error) throw error
    const { data, error: readError } = await actors.admin
      .from('garage_profiles')
      .select('stripe_customer_id')
      .eq('user_id', userId)
      .single<{ stripe_customer_id: string | null }>()
    if (readError) throw readError
    if (!data.stripe_customer_id) throw new Error('no customer')
    return data.stripe_customer_id
  },
  async reserve(userId, offer, credits) {
    const { data, error } = await actors.admin
      .rpc('reserve_checkout', { owner: userId, offer, credits })
      .single<{ id: string; status: Reservation['status']; stripe_session_id: string | null }>()
    if (
      error?.message === 'already_bought' ||
      error?.message === 'checkout_busy' ||
      error?.message === 'rate_limited'
    ) {
      throw new Refused(error.message)
    }
    if (error) throw error
    return { id: data.id, status: data.status, sessionId: data.stripe_session_id }
  },
  async open(id, sessionId, expiresAt) {
    const { error } = await actors.admin
      .from('checkout_sessions')
      .update({ status: 'open', stripe_session_id: sessionId, expires_at: expiresAt.toISOString() })
      .eq('id', id)
      .eq('status', 'creating')
    if (error) throw error
  },
  async close(id, from, status) {
    const { error } = await actors.admin
      .from('checkout_sessions')
      .update({ status })
      .eq('id', id)
      .eq('status', from)
    if (error) throw error
  },
}

/** A provider that counts its calls. Its sessions stay open until the test says otherwise. */
function fakePayments(overrides: Partial<Payments> = {}) {
  const sessions = new Map<string, { status: 'open' | 'complete' | 'expired'; url: string }>()
  const calls = {
    price: 0,
    customers: [] as string[],
    sessions: [] as SessionRequest[],
    found: [] as string[],
  }
  const payments: Payments = {
    async price(offer) {
      calls.price += 1
      return { price: `price_test_${offer}`, credits: 10 }
    },
    async createCustomer(userId) {
      calls.customers.push(userId)
      return `cus_test_${userId.replaceAll('-', '')}`
    },
    async createSession(request) {
      calls.sessions.push(request)
      // Slow enough for a parallel request to arrive while this one is creating.
      await new Promise((resolve) => setTimeout(resolve, 200))
      const id = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
      const url = `https://checkout.example.test/${id}`
      sessions.set(id, { status: 'open', url })
      return { id, url, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) }
    },
    async findSession(id) {
      calls.found.push(id)
      const session = sessions.get(id)
      return session ?? { status: 'expired', url: null }
    },
    // These tests buy Discovery: the customer has no subscription in the provider.
    async hasSubscription() {
      return false
    },
    ...overrides,
  }
  return { payments, calls, sessions }
}

function request(
  user: User | null,
  body: unknown = { offer: 'discovery' },
  {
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

async function checkout(user: User | null, payments: Payments | null, body?: unknown) {
  return answer(await handleCheckout(request(user, body), store, payments, get))
}

async function rowsOf(userId: string): Promise<CheckoutRow[]> {
  const { rows } = await db.query<CheckoutRow>(
    `select id, offer, credits, stripe_session_id, status from public.checkout_sessions
    where user_id = $1 order by created_at, id`,
    [userId],
  )
  return rows
}

async function customerOf(userId: string): Promise<string | null> {
  const { rows } = await db.query<{ stripe_customer_id: string | null }>(
    'select stripe_customer_id from public.garage_profiles where user_id = $1',
    [userId],
  )
  return rows[0]?.stripe_customer_id ?? null
}

/** Inserts a row as the owner of the table: setup only. */
async function seedRow(
  userId: string,
  { status = 'open', age = '1 minute', offer = 'discovery' } = {},
): Promise<string> {
  const sessionId = status === 'creating' ? null : `cs_test_${crypto.randomUUID()}`
  await db.query(
    `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status, created_at)
    values ($1, $2, 10, $3, $4, now() - $5::interval)`,
    [userId, offer, sessionId, status, age],
  )
  return sessionId ?? ''
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('the five cases of the ticket', () => {
  test('unknown offer: 400, and nothing is created', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments, { offer: 'platinum' })).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    })
    expect(await rowsOf(user.id)).toEqual([])
    expect(calls.customers).toEqual([])
    expect(calls.sessions).toEqual([])
  })

  test('no session yet: one customer, one session, and the server chooses the price', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()

    const result = await checkout(user, payments)

    expect(result.status).toBe(200)
    const body = result.body as { url: string; reused: boolean }
    expect(body.reused).toBe(false)
    expect(body.url).toMatch(/^https:\/\/checkout\.example\.test\/cs_test_/)
    expect(Object.keys(body).sort()).toEqual(['reused', 'url'])
    expect(calls.customers).toEqual([user.id])
    expect(await customerOf(user.id)).toBe(`cus_test_${user.id.replaceAll('-', '')}`)
    const rows = await rowsOf(user.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ offer: 'discovery', credits: 10, status: 'open' })
    expect(calls.sessions).toEqual([
      {
        offer: 'discovery',
        price: 'price_test_discovery',
        customer: `cus_test_${user.id.replaceAll('-', '')}`,
        userId: user.id,
        checkoutId: rows[0]?.id,
        origin: ORIGIN,
      },
    ])
  })

  test('an existing customer is reused: no new customer', async () => {
    const user = await newUser()
    await db.query('update public.garage_profiles set stripe_customer_id = $1 where user_id = $2', [
      `cus_test_existing_${user.id.replaceAll('-', '')}`,
      user.id,
    ])
    const { payments, calls } = fakePayments()

    expect((await checkout(user, payments)).status).toBe(200)
    expect(calls.customers).toEqual([])
    expect(calls.sessions[0]?.customer).toBe(`cus_test_existing_${user.id.replaceAll('-', '')}`)
  })

  test('a second Discovery purchase is refused', async () => {
    const user = await newUser()
    await seedRow(user.id, { status: 'complete', age: '2 days' })
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments)).toEqual({
      status: 409,
      body: { error: 'already_bought' },
    })
    expect(calls.sessions).toEqual([])
    expect(calls.customers).toEqual([])
  })

  test('an open row whose session was paid is refused, and the row becomes complete', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user.id)
    const { payments, sessions, calls } = fakePayments()
    sessions.set(sessionId, { status: 'complete', url: 'https://checkout.example.test/paid' })

    expect(await checkout(user, payments)).toEqual({
      status: 409,
      body: { error: 'already_bought' },
    })
    expect(calls.sessions).toEqual([])
    expect((await rowsOf(user.id)).map(({ status }) => status)).toEqual(['complete'])
  })

  test('two parallel requests: one session, the same URL in every 200', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()

    const results = await Promise.all([checkout(user, payments), checkout(user, payments)])

    expect(calls.sessions).toHaveLength(1)
    const urls = new Set<string>()
    for (const result of results) {
      if (result.status === 200) urls.add((result.body as { url: string }).url)
      else expect(result).toEqual({ status: 409, body: { error: 'checkout_busy' } })
    }
    expect(urls.size).toBe(1)
    expect((await rowsOf(user.id)).map(({ status }) => status)).toEqual(['open'])
  })
})

describe('sessions already there', () => {
  test('an open session is reused', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()
    const first = await checkout(user, payments)

    const second = await checkout(user, payments)

    expect(second).toEqual({
      status: 200,
      body: { url: (first.body as { url: string }).url, reused: true },
    })
    expect(calls.sessions).toHaveLength(1)
    expect(await rowsOf(user.id)).toHaveLength(1)
  })

  test('an expired session is replaced, and its row becomes expired', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user.id)
    const { payments, sessions, calls } = fakePayments()
    sessions.set(sessionId, { status: 'expired', url: '' })

    const result = await checkout(user, payments)

    expect(result).toMatchObject({ status: 200, body: { reused: false } })
    expect(calls.sessions).toHaveLength(1)
    expect((await rowsOf(user.id)).map(({ status }) => status)).toEqual(['expired', 'open'])
  })

  test('a row still creating after 60 s is treated as expired', async () => {
    const user = await newUser()
    await seedRow(user.id, { status: 'creating', age: '61 seconds' })
    const { payments, calls } = fakePayments()

    expect((await checkout(user, payments)).status).toBe(200)
    expect(calls.sessions).toHaveLength(1)
    expect((await rowsOf(user.id)).map(({ status }) => status)).toEqual(['expired', 'open'])
  })

  test('a row still creating for less than 60 s: 409 checkout_busy', async () => {
    const user = await newUser()
    await seedRow(user.id, { status: 'creating', age: '10 seconds' })
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments)).toEqual({
      status: 409,
      body: { error: 'checkout_busy' },
    })
    expect(calls.sessions).toEqual([])
  })

  test('user B cannot get the open session of user A', async () => {
    const userA = await newUser()
    const userB = await newUser()
    const { payments, calls } = fakePayments()
    const ofA = await checkout(userA, payments)

    const ofB = await checkout(userB, payments)

    expect(ofB).toMatchObject({ status: 200, body: { reused: false } })
    expect((ofB.body as { url: string }).url).not.toBe((ofA.body as { url: string }).url)
    expect(calls.sessions.map(({ userId }) => userId)).toEqual([userA.id, userB.id])
    expect(calls.found).toEqual([])
  })

  test('more than 10 sessions in the last hour: 429 rate_limited', async () => {
    const user = await newUser()
    for (let index = 0; index < 10; index += 1) {
      await seedRow(user.id, { status: 'expired', age: '30 minutes' })
    }
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments)).toEqual({
      status: 429,
      body: { error: 'rate_limited' },
    })
    expect(calls.sessions).toEqual([])
  })

  test('sessions older than an hour do not count', async () => {
    const user = await newUser()
    for (let index = 0; index < 10; index += 1) {
      await seedRow(user.id, { status: 'expired', age: '61 minutes' })
    }
    const { payments } = fakePayments()

    expect((await checkout(user, payments)).status).toBe(200)
  })
})

describe('refusals', () => {
  test('a subscription whose Price is missing from the catalogue: 409', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments({ price: async () => null })

    for (const offer of ['starter', 'pro']) {
      expect(await checkout(user, payments, { offer })).toEqual({
        status: 409,
        body: { error: 'offer_unavailable' },
      })
    }
    expect(calls.sessions).toEqual([])
    expect(await rowsOf(user.id)).toEqual([])
  })

  test('an unverified account: 403, read from the account', async () => {
    const user = await newUser({ verified: false })
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments)).toEqual({ status: 403, body: { error: 'unverified' } })
    expect(calls.sessions).toEqual([])
  })

  test.each([
    ['an extra key', { offer: 'discovery', extra: true }],
    ['an amount', { offer: 'discovery', amount: 1 }],
    ['a price', { offer: 'discovery', price: 'price_test_other' }],
    ['a customer', { offer: 'discovery', customer: 'cus_test_other' }],
    ['a URL', { offer: 'discovery', success_url: 'https://evil.example.test' }],
    ['no offer', {}],
    ['an array', [{ offer: 'discovery' }]],
  ])('a body with %s: 400', async (_name, body) => {
    const user = await newUser()
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments, body)).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    })
    expect(calls.sessions).toEqual([])
  })

  test('a foreign or missing origin: 403, and nothing is created', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()

    for (const origin of [
      'https://evil.example.test',
      'https://showroom-a.b-team.vercel.app',
      null,
    ]) {
      const response = await handleCheckout(
        request(user, undefined, { origin }),
        store,
        payments,
        get,
      )
      expect(await answer(response)).toEqual({ status: 403, body: { error: 'origin_not_allowed' } })
    }
    expect(calls.sessions).toEqual([])
  })

  test('a preview origin matches its pattern', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments()
    const origin = 'https://showroom-git-feature-1-team.vercel.app'

    const response = await handleCheckout(
      request(user, undefined, { origin }),
      store,
      payments,
      get,
    )

    expect(response.status).toBe(200)
    expect(calls.sessions[0]?.origin).toBe(origin)
  })

  test('no token or an invalid token: 401', async () => {
    const { payments } = fakePayments()

    expect(await checkout(null, payments)).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect(await checkout({ id: '', token: 'not-a-token' }, payments)).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
  })

  test('another garage owner: 409 wrong_user', async () => {
    const user = await newUser()
    const { payments } = fakePayments()
    const headers = { 'X-Garage-Owner': crypto.randomUUID() }

    const response = await handleCheckout(
      request(user, undefined, { headers }),
      store,
      payments,
      get,
    )

    expect(await answer(response)).toEqual({ status: 409, body: { error: 'wrong_user' } })
  })

  test('no garage profile: 409 no_profile', async () => {
    const user = await newUser()
    await db.query('delete from public.garage_profiles where user_id = $1', [user.id])
    const { payments, calls } = fakePayments()

    expect(await checkout(user, payments)).toEqual({ status: 409, body: { error: 'no_profile' } })
    expect(calls.sessions).toEqual([])
  })

  test('another method: 405, and OPTIONS answers the preflight', async () => {
    const user = await newUser()
    const { payments } = fakePayments()

    const put = await handleCheckout(
      request(user, undefined, { method: 'GET' }),
      store,
      payments,
      get,
    )
    const options = await handleCheckout(
      request(null, undefined, { method: 'OPTIONS' }),
      store,
      payments,
      get,
    )

    expect(await answer(put)).toEqual({ status: 405, body: { error: 'method_not_allowed' } })
    expect(options.status).toBe(204)
  })
})

describe('payments unavailable', () => {
  test.each([
    ['nothing configured', {}],
    ['a live key in test mode', { STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_MODE: 'test' }], // gitleaks:allow
    ['a test key in live mode', { STRIPE_SECRET_KEY: 'rk_test_x', STRIPE_MODE: 'live' }], // gitleaks:allow
    ['no mode', { STRIPE_SECRET_KEY: 'sk_test_x' }], // gitleaks:allow
  ])('%s: no provider', (_name, env: Record<string, string>) => {
    expect(choosePayments((name) => env[name])).toBeNull()
  })

  test('a key in the mode of the environment gives a provider', () => {
    const env: Record<string, string> = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_MODE: 'test' } // gitleaks:allow
    expect(choosePayments((name) => env[name])).not.toBeNull()
  })

  test('without a provider: 503, and nothing is reserved', async () => {
    const user = await newUser()

    expect(await checkout(user, null)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(await rowsOf(user.id)).toEqual([])
  })

  test('a missing or invalid price: 503', async () => {
    const user = await newUser()
    const { payments, calls } = fakePayments({
      price: async () => {
        throw new Error('invalid_price')
      },
    })

    expect(await checkout(user, payments)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(calls.sessions).toEqual([])
  })

  test('a provider failure: 503, and the row is released', async () => {
    const user = await newUser()
    const failing = fakePayments({
      createSession: async () => {
        throw new Error('stripe_status_500')
      },
    })

    expect(await checkout(user, failing.payments)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect((await rowsOf(user.id)).map(({ status }) => status)).toEqual(['failed'])

    // Released: the next request creates a session at once.
    const { payments } = fakePayments()
    expect((await checkout(user, payments)).status).toBe(200)
  })
})

describe('the table', () => {
  test('clients can neither read nor write it', async () => {
    const { payments } = fakePayments()
    const userA = { id: actors.userA.id, token: '' }
    const { data } = await actors.userA.client.auth.getSession()
    userA.token = data.session?.access_token ?? ''
    expect((await checkout(userA, payments)).status).toBe(200)
    const before = await rowsOf(actors.userA.id)
    expect(before).toHaveLength(1)
    const id = before[0]?.id

    for (const client of [actors.userA.client, actors.userB.client, actors.anonymous]) {
      const table = () => client.from('checkout_sessions')
      const answers = [
        await table().select(),
        await table().insert({ user_id: actors.userA.id, offer: 'discovery', credits: 10 }),
        await table().update({ credits: 99 }).eq('id', id),
        await table().delete().eq('id', id),
      ]
      expect(answers.map(({ error }) => error?.code)).toEqual(['42501', '42501', '42501', '42501'])
    }
    expect(await rowsOf(actors.userA.id)).toEqual(before)
  })

  test('clients cannot execute reserve_checkout', async () => {
    const { rows } = await db.query(
      `select role, has_function_privilege(role, 'public.reserve_checkout(uuid, text, integer)',
        'execute') as reserve
      from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    )
    const call = await actors.userB.client.rpc('reserve_checkout', {
      owner: actors.userB.id,
      offer: 'discovery',
      credits: 10,
    })

    expect(rows).toEqual([
      { role: 'anon', reserve: false },
      { role: 'authenticated', reserve: false },
      { role: 'service_role', reserve: true },
    ])
    expect(call.error?.code).toBe('42501')
  })

  test('the rows of a deleted account are deleted with it', async () => {
    const user = await newUser()
    await seedRow(user.id, { status: 'expired' })

    const { error } = await actors.admin.auth.admin.deleteUser(user.id)
    if (error) throw error
    extraUsers.splice(extraUsers.indexOf(user.id), 1)

    expect(await rowsOf(user.id)).toEqual([])
  })
})

describe('the local function, with the simulated provider', () => {
  test('creates a simulated customer and session, with a return URL of the app', async () => {
    const { apiUrl, publishableKey } = inject('stack')
    const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
    const created = await actors.admin.auth.admin.createUser({
      ...credentials,
      email_confirm: true,
    })
    if (created.error) throw created.error
    const { id } = created.data.user
    extraUsers.push(id)
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const signIn = await client.auth.signInWithPassword(credentials)
    if (signIn.error) throw signIn.error

    const { data, error } = await client.functions.invoke<{ url: string; reused: boolean }>(
      FUNCTION,
      { body: { offer: 'discovery' }, headers: { Origin: ORIGIN, 'X-Garage-Owner': id } },
    )
    if (error instanceof FunctionsHttpError) {
      throw new Error(`status ${(error.context as Response).status}`)
    }
    if (error) throw error

    const rows = await rowsOf(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ offer: 'discovery', credits: 10, status: 'open' })
    const sessionId = rows[0]?.stripe_session_id ?? ''
    expect(sessionId).toMatch(/^cs_sim_[0-9a-f]{32}$/)
    expect(data).toEqual({
      url: `${ORIGIN}/paiement?session_id=${sessionId}`,
      reused: false,
    })
    expect(await customerOf(id)).toBe(`cus_sim_${id.replaceAll('-', '')}`)
  })
})
