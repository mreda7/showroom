import { createClient, FunctionsHttpError } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import {
  choosePayments,
  chooseSubscriptionPayments,
} from '../../supabase/functions/_shared/payments.ts'
import {
  handleCheckout,
  Refused,
  type Reservation,
  type Store,
} from '../../supabase/functions/checkout/checkout.ts'
import {
  handleOffers,
  type ListedPrice,
  type Store as OffersStore,
} from '../../supabase/functions/offers/offers.ts'
import {
  handleWebhook,
  type Store as WebhookStore,
} from '../../supabase/functions/stripe-webhook/webhook.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { RECEIVED, SECRET } from './support/stripe-billing'
import { newTestEmail } from './support/sweep'

const ORIGIN = 'http://127.0.0.1:4173'
const ENV: Record<string, string> = {
  APP_ORIGINS: ORIGIN,
  STRIPE_SECRET_KEY: 'sk_test_not_a_real_key', // gitleaks:allow
  STRIPE_MODE: 'test',
  STRIPE_WEBHOOK_SECRET: SECRET,
}
const get = (name: string) => ENV[name]
const STRIPE = 'https://api.stripe.com/v1'

interface User {
  id: string
  token: string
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

/** A fictitious Stripe Price: the amounts of these tests are obviously not real ones. */
function price(
  lookupKey: string,
  {
    interval = 'month',
    credits = '30',
    ...overrides
  }: Partial<ListedPrice> & {
    interval?: string
    credits?: string
  } = {},
): ListedPrice {
  const recurring = lookupKey !== 'discovery'
  return {
    id: `price_test_${lookupKey}`,
    active: true,
    currency: 'eur',
    type: recurring ? 'recurring' : 'one_time',
    lookup_key: lookupKey,
    unit_amount: 1000,
    tax_behavior: 'inclusive',
    metadata: { credits },
    recurring: recurring ? { interval } : null,
    ...overrides,
  }
}

const FULL_CATALOGUE = [price('discovery', { credits: '10' }), price('starter'), price('pro')]

interface StripeCall {
  path: string
  headers: Headers
  body: URLSearchParams
}

/**
 * Stripe behind the real client: only the network is fake. Its sessions stay open. Any other host
 * (the local stack) goes through.
 */
function fakeStripe(catalogue: ListedPrice[] = FULL_CATALOGUE) {
  const original = globalThis.fetch
  const calls: StripeCall[] = []
  const sessions = new Map<string, string>()
  const reply = (body: object) => new Response(JSON.stringify(body), { status: 200 })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!url.href.startsWith(STRIPE)) return original(input, init)
    const path = url.pathname.replace('/v1', '')
    calls.push({
      path,
      headers: new Headers(init.headers),
      body: new URLSearchParams(typeof init.body === 'string' ? init.body : ''),
    })
    if (path === '/prices') {
      const keys = url.searchParams.getAll('lookup_keys[]')
      return reply({ data: catalogue.filter(({ lookup_key }) => keys.includes(lookup_key ?? '')) })
    }
    // The customers of these tests have no subscription yet.
    if (path === '/subscriptions') return reply({ object: 'list', data: [], has_more: false })
    if (path === '/customers') return reply({ id: `cus_test_${crypto.randomUUID().slice(0, 8)}` })
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60
    if (path === '/checkout/sessions') {
      const id = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
      const sessionUrl = `https://checkout.stripe.com/c/pay/${id}`
      sessions.set(id, sessionUrl)
      return reply({ id, url: sessionUrl, status: 'open', expires_at: expires })
    }
    const id = path.replace('/checkout/sessions/', '')
    const found = sessions.get(id)
    return reply({
      id,
      url: found ?? null,
      status: found ? 'open' : 'expired',
      expires_at: expires,
    })
  })
  const created = () => calls.filter(({ path }) => path === '/checkout/sessions')
  return { calls, created }
}

function request(user: User, body: unknown): Request {
  return new Request('https://functions.example.test/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.token}`,
      Origin: ORIGIN,
    },
    body: JSON.stringify(body),
  })
}

async function checkout(user: User, body: unknown, env = get) {
  const response = await handleCheckout(request(user, body), store, choosePayments(env), env)
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

interface CheckoutRow {
  id: string
  offer: string
  credits: number
  status: string
  stripe_session_id: string | null
}

async function rowsOf(userId: string): Promise<CheckoutRow[]> {
  const { rows } = await db.query<CheckoutRow>(
    `select id, offer, credits, status, stripe_session_id from public.checkout_sessions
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

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('a subscription Checkout', () => {
  test('starter: a subscription session, quantity 1, no promotion codes, the customer of the user', async () => {
    const user = await newUser()
    const { created } = fakeStripe()

    const result = await checkout(user, { offer: 'starter' })

    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//),
      reused: false,
    })
    const rows = await rowsOf(user.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ offer: 'starter', credits: 30, status: 'open' })
    expect(created()).toHaveLength(1)
    const [call] = created()
    const body = call?.body ?? new URLSearchParams()
    expect(body.get('mode')).toBe('subscription')
    expect(body.get('line_items[0][price]')).toBe('price_test_starter')
    expect(body.get('line_items[0][quantity]')).toBe('1')
    expect(body.get('allow_promotion_codes')).not.toBe('true')
    expect(body.get('customer')).toBe(await customerOf(user.id))
    expect(body.get('customer')).toMatch(/^cus_test_/)
    expect(body.get('subscription_data[metadata][user_id]')).toBe(user.id)
    expect(body.get('client_reference_id')).toBe(user.id)
    // Stripe refuses `invoice_creation` outside the payment mode: a subscription has its invoices.
    expect(body.get('invoice_creation[enabled]')).toBeNull()
    expect(body.get('success_url')).toBe(`${ORIGIN}/paiement?session_id={CHECKOUT_SESSION_ID}`)
    expect(body.get('cancel_url')).toBe(`${ORIGIN}/offres?paiement=annule`)
    expect(call?.headers.get('Idempotency-Key')).toBe(`checkout:${rows[0]?.id}`)
    expect(rows[0]?.stripe_session_id).toBe(String(result.body.url).split('/').pop())
  })

  test('a session already open for starter is reused', async () => {
    const user = await newUser()
    const { created } = fakeStripe()

    const first = await checkout(user, { offer: 'starter' })
    const second = await checkout(user, { offer: 'starter' })

    expect(second).toEqual({ status: 200, body: { url: first.body.url, reused: true } })
    expect(created()).toHaveLength(1)
  })

  test('pro: a subscription session with the Price of pro', async () => {
    const user = await newUser()
    const { created } = fakeStripe()

    expect((await checkout(user, { offer: 'pro' })).status).toBe(200)

    expect(created()[0]?.body.get('mode')).toBe('subscription')
    expect(created()[0]?.body.get('line_items[0][price]')).toBe('price_test_pro')
  })

  test('Discovery keeps the payment mode', async () => {
    const user = await newUser()
    const { created } = fakeStripe()

    expect((await checkout(user, { offer: 'discovery' })).status).toBe(200)

    expect(created()[0]?.body.get('mode')).toBe('payment')
    expect(created()[0]?.body.get('subscription_data[metadata][user_id]')).toBeNull()
  })

  test('already_bought stays specific to Discovery', async () => {
    const user = await newUser()
    await db.query(
      `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
      values ($1, 'discovery', 10, $2, 'complete')`,
      [user.id, `cs_test_${crypto.randomUUID().replaceAll('-', '')}`],
    )
    fakeStripe()

    expect(await checkout(user, { offer: 'discovery' })).toEqual({
      status: 409,
      body: { error: 'already_bought' },
    })
    expect((await checkout(user, { offer: 'starter' })).status).toBe(200)
  })
})

describe('offers missing from the catalogue', () => {
  const offersStore: OffersStore = {
    findUser: (token) => store.findUser(token),
    discoveryBought: async () => false,
  }

  async function offersOf(user: User, catalogue: ListedPrice[]) {
    const prices = { list: async () => catalogue }
    const response = await handleOffers(
      new Request('https://functions.example.test/offers', {
        headers: { Authorization: `Bearer ${user.token}` },
      }),
      offersStore,
      prices,
    )
    return {
      status: response.status,
      body: (await response.json()) as { offers: Record<string, unknown>[] },
    }
  }

  test('no pro: checkout answers 409 offer_unavailable, and offers shows Pro unavailable', async () => {
    const user = await newUser()
    const catalogue = [price('discovery', { credits: '10' }), price('starter')]
    const { created } = fakeStripe(catalogue)

    expect(await checkout(user, { offer: 'pro' })).toEqual({
      status: 409,
      body: { error: 'offer_unavailable' },
    })
    expect(created()).toEqual([])
    expect(await rowsOf(user.id)).toEqual([])

    const offers = await offersOf(user, catalogue)
    expect(offers.status).toBe(200)
    expect(offers.body.offers.map(({ id, available }) => ({ id, available }))).toEqual([
      { id: 'discovery', available: true },
      { id: 'starter', available: true },
      { id: 'pro', available: false },
    ])
  })

  test('a yearly Price is not a monthly plan: 409, and unavailable', async () => {
    const user = await newUser()
    const catalogue = [
      price('discovery', { credits: '10' }),
      price('starter', { interval: 'year' }),
      price('pro'),
    ]
    const { created } = fakeStripe(catalogue)

    expect(await checkout(user, { offer: 'starter' })).toEqual({
      status: 409,
      body: { error: 'offer_unavailable' },
    })
    expect(created()).toEqual([])

    const offers = await offersOf(user, catalogue)
    expect(offers.body.offers.map(({ id, available }) => ({ id, available }))).toEqual([
      { id: 'discovery', available: true },
      { id: 'starter', available: false },
      { id: 'pro', available: true },
    ])
  })

  test('starter and pro with monthly Prices are available', async () => {
    const offers = await offersOf(await newUser(), FULL_CATALOGUE)

    expect(
      offers.body.offers.map(({ id, interval, available }) => [id, interval, available]),
    ).toEqual([
      ['discovery', null, true],
      ['starter', 'month', true],
      ['pro', 'month', true],
    ])
  })
})

describe('the errors of checkout still apply to subscriptions', () => {
  test('an unverified account: 403', async () => {
    const user = await newUser({ verified: false })
    const { created } = fakeStripe()

    expect(await checkout(user, { offer: 'starter' })).toEqual({
      status: 403,
      body: { error: 'unverified' },
    })
    expect(created()).toEqual([])
  })

  test('a body with more than the offer: 400', async () => {
    const user = await newUser()
    fakeStripe()

    expect(await checkout(user, { offer: 'starter', quantity: 2 })).toEqual({
      status: 400,
      body: { error: 'invalid_input' },
    })
  })

  test('a Price outside the contract: 503', async () => {
    const user = await newUser()
    const { created } = fakeStripe([
      price('discovery'),
      price('starter', { credits: '' }),
      price('pro'),
    ])

    expect(await checkout(user, { offer: 'starter' })).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(created()).toEqual([])
  })
})

describe('the simulated provider', () => {
  test.each([['test'], ['live']])('refused when STRIPE_MODE is %s: 503', async (mode) => {
    const env: Record<string, string> = {
      APP_ORIGINS: ORIGIN,
      PAYMENT_PROVIDER: 'simulated',
      STRIPE_MODE: mode,
    }
    const read = (name: string) => env[name]
    const user = await newUser()

    expect(choosePayments(read)).toBeNull()
    expect(chooseSubscriptionPayments(read)).toBeNull()
    expect(await checkout(user, { offer: 'starter' }, read)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(await rowsOf(user.id)).toEqual([])
  })

  test('without STRIPE_MODE: a session that returns to the app', async () => {
    const env: Record<string, string> = { APP_ORIGINS: ORIGIN, PAYMENT_PROVIDER: 'simulated' }
    const read = (name: string) => env[name]
    const user = await newUser()

    const result = await checkout(user, { offer: 'starter' }, read)

    expect(result.status).toBe(200)
    const [row] = await rowsOf(user.id)
    expect(row).toMatchObject({ offer: 'starter', status: 'open' })
    expect(result.body).toEqual({
      url: `${ORIGIN}/paiement?session_id=${row?.stripe_session_id}`,
      reused: false,
    })
  })

  test('the local function opens a subscription session', async () => {
    const user = await newUser()
    const { apiUrl, publishableKey } = inject('stack')
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${user.token}` } },
    })

    const { data, error } = await client.functions.invoke<{ url: string; reused: boolean }>(
      'checkout',
      { body: { offer: 'pro' }, headers: { Origin: ORIGIN, 'X-Garage-Owner': user.id } },
    )
    if (error instanceof FunctionsHttpError) {
      throw new Error(`status ${(error.context as Response).status}`)
    }
    if (error) throw error

    const [row] = await rowsOf(user.id)
    expect(row).toMatchObject({ offer: 'pro', status: 'open' })
    expect(data).toEqual({
      url: `${ORIGIN}/paiement?session_id=${row?.stripe_session_id}`,
      reused: false,
    })
  })
})

describe('the webhook and subscription sessions', () => {
  const webhookStore: WebhookStore = {
    async ownerOf(sessionId) {
      const { rows } = await db.query<{ user_id: string }>(
        'select user_id from public.checkout_sessions where stripe_session_id = $1',
        [sessionId],
      )
      return rows[0]?.user_id ?? null
    },
    async offerOf(sessionId) {
      const { rows } = await db.query<{ offer: 'discovery' | 'starter' | 'pro' }>(
        'select offer from public.checkout_sessions where stripe_session_id = $1',
        [sessionId],
      )
      return rows[0]?.offer ?? null
    },
    async grant(sessionId) {
      const { error } = await actors.admin.rpc('grant_checkout', { session: sessionId })
      if (error) throw error
    },
    async close(sessionId, status) {
      await db.query(
        `update public.checkout_sessions set status = $2
        where stripe_session_id = $1 and status = 'open'`,
        [sessionId, status],
      )
    },
  }

  async function seedSubscriptionRow(userId: string): Promise<string> {
    const sessionId = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
    await db.query(
      `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
      values ($1, 'starter', 30, $2, 'open')`,
      [userId, sessionId],
    )
    return sessionId
  }

  async function deliver(type: string, sessionId: string, userId: string) {
    const { createHmac } = await import('node:crypto')
    const body = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`,
      object: 'event',
      type,
      livemode: false,
      data: {
        object: {
          id: sessionId,
          object: 'checkout.session',
          mode: 'subscription',
          status: type === 'checkout.session.expired' ? 'expired' : 'complete',
          payment_status: type === 'checkout.session.expired' ? 'unpaid' : 'paid',
          client_reference_id: userId,
          subscription: 'sub_test_one',
          metadata: {},
        },
      },
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const signature = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex')
    const response = await handleWebhook(
      new Request('https://functions.example.test/stripe-webhook', {
        method: 'POST',
        headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` },
        body,
      }),
      webhookStore,
      get,
      Date.now(),
    )
    return { status: response.status, body: (await response.json()) as unknown }
  }

  async function statusOf(sessionId: string) {
    const { rows } = await db.query<{ status: string }>(
      'select status from public.checkout_sessions where stripe_session_id = $1',
      [sessionId],
    )
    return rows[0]?.status
  }

  async function ledgerOf(userId: string) {
    const { rows } = await db.query(
      "select * from public.credit_ledger where user_id = $1 and source <> 'trial'",
      [userId],
    )
    return rows
  }

  test('completed: the row is complete, and no credit is granted', async () => {
    const user = await newUser()
    const sessionId = await seedSubscriptionRow(user.id)

    expect(await deliver('checkout.session.completed', sessionId, user.id)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('complete')
    expect(await ledgerOf(user.id)).toEqual([])
  })

  test('expired: the row is expired, and no credit is granted', async () => {
    const user = await newUser()
    const sessionId = await seedSubscriptionRow(user.id)

    expect(await deliver('checkout.session.expired', sessionId, user.id)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('expired')
    expect(await ledgerOf(user.id)).toEqual([])
  })

  test('a late expiry leaves a complete row complete', async () => {
    const user = await newUser()
    const sessionId = await seedSubscriptionRow(user.id)

    await deliver('checkout.session.completed', sessionId, user.id)
    expect(await deliver('checkout.session.expired', sessionId, user.id)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('complete')
  })
})
