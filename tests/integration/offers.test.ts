import { FunctionsHttpError } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import type { StripePrice } from '../../supabase/functions/_shared/stripe.ts'
import {
  FRANCE_VAT_RATE,
  handleOffers,
  type ListedPrice,
  type Prices,
  type Store,
} from '../../supabase/functions/offers/offers.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const FUNCTION = 'offers'

let db: Client
let actors: TestActors

/** The store of the function, on the real database, through the service role as index.ts. */
const store: Store = {
  async findUser(token) {
    const { data, error } = await actors.admin.auth.getUser(token)
    return error ? null : (data.user?.id ?? null)
  },
  async discoveryBought(userId) {
    const { data, error } = await actors.admin
      .from('checkout_sessions')
      .select('id')
      .eq('user_id', userId)
      .eq('offer', 'discovery')
      .eq('status', 'complete')
      .limit(1)
    if (error) throw error
    return data.length > 0
  },
}

/** A fictitious Stripe Price: the amounts of these tests are obviously not real ones. */
function price(
  lookupKey: string,
  overrides: Partial<ListedPrice> = {},
  { amount = 1000, credits = '10' } = {},
): ListedPrice {
  const recurring = lookupKey !== 'discovery'
  const base: StripePrice = {
    id: `price_test_${lookupKey}`,
    active: true,
    currency: 'eur',
    type: recurring ? 'recurring' : 'one_time',
    lookup_key: lookupKey,
    unit_amount: amount,
    metadata: { credits },
  }
  return {
    ...base,
    tax_behavior: 'inclusive',
    recurring: recurring ? { interval: lookupKey === 'pro' ? 'year' : 'month' } : null,
    ...overrides,
  }
}

/** A fake provider that answers the given Prices, and counts its calls. */
function fakePrices(listed: ListedPrice[] = [price('discovery'), price('starter'), price('pro')]) {
  const calls: string[][] = []
  const prices: Prices = {
    async list(lookupKeys) {
      calls.push([...lookupKeys])
      return listed
    },
  }
  return { prices, calls }
}

async function tokenOf(user: TestActors['userA']): Promise<string> {
  const { data } = await user.client.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('no session')
  return token
}

function request(token: string | null, method = 'GET'): Request {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  return new Request(`https://functions.example.test/${FUNCTION}`, { method, headers })
}

async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as unknown }
}

async function offers(token: string | null, prices: Prices | null) {
  return answer(await handleOffers(request(token), store, prices))
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  await actors.cleanup()
  await db.end()
})

describe('the answer', () => {
  test('three offers, in order, with their shape; one call to the provider', async () => {
    const { prices, calls } = fakePrices([
      price('pro', {}, { amount: 9000, credits: '100' }),
      price('discovery', {}, { amount: 1200, credits: '10' }),
      price('starter', {}, { amount: 4800, credits: '30' }),
    ])

    const response = await handleOffers(request(await tokenOf(actors.userA)), store, prices)

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({
      offers: [
        {
          id: 'discovery',
          kind: 'pack',
          credits: 10,
          interval: null,
          amountExclVat: 1000,
          amountInclVat: 1200,
          currency: 'eur',
          available: true,
        },
        {
          id: 'starter',
          kind: 'subscription',
          credits: 30,
          interval: 'month',
          amountExclVat: 4000,
          amountInclVat: 4800,
          currency: 'eur',
          available: true,
        },
        {
          id: 'pro',
          kind: 'subscription',
          credits: 100,
          interval: 'year',
          amountExclVat: 7500,
          amountInclVat: 9000,
          currency: 'eur',
          available: false,
        },
      ],
    })
    expect(calls).toEqual([['discovery', 'starter', 'pro']])
  })

  test('the rate is the French standard rate', () => {
    expect(FRANCE_VAT_RATE).toBe(0.2)
  })

  test.each([
    // Inclusive: excl. = round(amount / 1.2), half-up to the cent.
    ['inclusive', 1000, 833, 1000],
    ['inclusive', 3, 3, 3], // 2.5 → 3
    ['inclusive', 9, 8, 9], // 7.5 → 8
    ['inclusive', 6, 5, 6],
    ['inclusive', 1, 1, 1], // 0.83 → 1
    // Exclusive or unset: incl. = round(amount × 1.2).
    ['exclusive', 1000, 1000, 1200],
    ['exclusive', 1, 1, 1], // 1.2 → 1
    ['exclusive', 3, 3, 4], // 3.6 → 4
    ['unspecified', 7, 7, 8], // 8.4 → 8
    [null, 13, 13, 16], // 15.6 → 16
    [undefined, 999, 999, 1199], // 1198.8 → 1199
  ])('tax_behavior %s, %i cents: %i excl., %i incl.', async (behavior, amount, excl, incl) => {
    const discovery = price('discovery', { tax_behavior: behavior }, { amount })
    if (behavior === undefined) delete discovery.tax_behavior
    const { prices } = fakePrices([discovery, price('starter'), price('pro')])

    const result = await offers(await tokenOf(actors.userA), prices)

    expect(result.status).toBe(200)
    const [first] = (result.body as { offers: { amountExclVat: number; amountInclVat: number }[] })
      .offers
    expect(first).toMatchObject({ amountExclVat: excl, amountInclVat: incl })
    expect(Number.isInteger(first?.amountExclVat)).toBe(true)
    expect(Number.isInteger(first?.amountInclVat)).toBe(true)
  })

  test('Discovery already bought: not available', async () => {
    await db.query(
      `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
      values ($1, 'discovery', 10, $2, 'complete')`,
      [actors.userB.id, `cs_test_${crypto.randomUUID().replaceAll('-', '')}`],
    )
    const { prices } = fakePrices()

    const result = await offers(await tokenOf(actors.userB), prices)

    expect(result.status).toBe(200)
    const body = result.body as { offers: { id: string; available: boolean }[] }
    expect(body.offers.map(({ id, available }) => ({ id, available }))).toEqual([
      { id: 'discovery', available: false },
      { id: 'starter', available: true },
      { id: 'pro', available: false },
    ])
  })

  test('a Discovery session that is only open or expired keeps Discovery available', async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
      values ($1, 'discovery', 10, $2, 'expired') returning id`,
      [actors.userA.id, `cs_test_${crypto.randomUUID().replaceAll('-', '')}`],
    )
    const { prices } = fakePrices()

    const result = await offers(await tokenOf(actors.userA), prices)

    await db.query('delete from public.checkout_sessions where id = $1', [rows[0]?.id])
    const body = result.body as { offers: { id: string; available: boolean }[] }
    expect(body.offers[0]).toMatchObject({ id: 'discovery', available: true })
  })
})

describe('errors', () => {
  test('no token or an invalid one: 401', async () => {
    const { prices, calls } = fakePrices()

    for (const token of [null, 'not-a-token']) {
      const response = await handleOffers(request(token), store, prices)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await answer(response)).toEqual({ status: 401, body: { error: 'unauthorized' } })
    }
    expect(calls).toEqual([])
  })

  test('another method: 405, and OPTIONS answers the preflight', async () => {
    const { prices } = fakePrices()
    const token = await tokenOf(actors.userA)

    for (const method of ['POST', 'PUT', 'DELETE']) {
      expect(await answer(await handleOffers(request(token, method), store, prices))).toEqual({
        status: 405,
        body: { error: 'method_not_allowed' },
      })
    }
    const options = await handleOffers(request(null, 'OPTIONS'), store, prices)
    expect(options.status).toBe(204)
    expect(options.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS')
  })

  test('payments not configured: 503', async () => {
    expect(await offers(await tokenOf(actors.userA), null)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
  })

  test.each([
    ['a missing Discovery Price', [price('starter'), price('pro')]],
    ['no Price at all', []],
    ['an inactive Price', [price('discovery'), price('starter', { active: false }), price('pro')]],
    ['another currency', [price('discovery', { currency: 'usd' }), price('starter'), price('pro')]],
    ['no amount', [price('discovery', { unit_amount: null }), price('starter'), price('pro')]],
    ['no credits', [price('discovery'), price('starter'), price('pro', { metadata: {} })]],
    [
      'a pack sold as a subscription',
      [price('discovery', { type: 'recurring' }), price('starter'), price('pro')],
    ],
    [
      'a weekly subscription',
      [price('discovery'), price('starter', { recurring: { interval: 'week' } }), price('pro')],
    ],
    [
      'a negative amount',
      [price('discovery', { unit_amount: -1 }), price('starter'), price('pro')],
    ],
  ])('%s: 503', async (_name, listed) => {
    const { prices } = fakePrices(listed)

    expect(await offers(await tokenOf(actors.userA), prices)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
  })

  test('a provider failure: 503', async () => {
    const prices: Prices = {
      list: async () => {
        throw new Error('stripe_status_500')
      },
    }

    expect(await offers(await tokenOf(actors.userA), prices)).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
  })

  test('anything else: 500, and the log holds only the code and the status', async () => {
    const logged: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args)
    })
    const failing: Store = {
      findUser: store.findUser,
      discoveryBought: async () => {
        throw new Error(`database down for ${actors.userA.id}`)
      },
    }
    const { prices } = fakePrices()

    const response = await handleOffers(request(await tokenOf(actors.userA)), failing, prices)

    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await answer(response)).toEqual({ status: 500, body: { error: 'unexpected' } })
    expect(logged).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
  })
})

describe('the local function, with the simulated provider', () => {
  test('answers the fictitious catalogue', async () => {
    const { data, error } = await actors.userA.client.functions.invoke<unknown>(FUNCTION, {
      method: 'GET',
    })
    if (error instanceof FunctionsHttpError) {
      throw new Error(`status ${(error.context as Response).status}`)
    }
    if (error) throw error

    const body = data as { offers: Record<string, unknown>[] }
    expect(
      body.offers.map(({ id, kind, interval, available }) => [id, kind, interval, available]),
    ).toEqual([
      ['discovery', 'pack', null, true],
      ['starter', 'subscription', 'month', true],
      ['pro', 'subscription', 'month', true],
    ])
    for (const offer of body.offers) {
      expect(offer.currency).toBe('eur')
      expect(Number.isInteger(offer.amountExclVat)).toBe(true)
      expect(Number.isInteger(offer.amountInclVat)).toBe(true)
      expect(offer.amountInclVat as number).toBeGreaterThan(offer.amountExclVat as number)
    }
  })
})
