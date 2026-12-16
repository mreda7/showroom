// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createStripe, STRIPE_VERSION, type SessionInput } from './stripe.ts'

const KEY = 'sk_test_not_a_real_key' // gitleaks:allow
const USER = '6f9c2b1e-3a4d-4e5f-8a7b-9c0d1e2f3a4b'
const CHECKOUT = '0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9'

const INPUT: SessionInput = {
  offer: 'discovery',
  price: 'price_test_discovery',
  customer: 'cus_test_one',
  userId: USER,
  checkoutId: CHECKOUT,
  origin: 'https://app.example.test',
}

const SESSION = {
  id: 'cs_test_one',
  url: 'https://checkout.stripe.com/c/pay/cs_test_one',
  status: 'open',
  expires_at: 1_900_000_000,
}

interface Call {
  url: string
  method: string
  headers: Headers
  body: URLSearchParams
}

/** Replaces fetch with one answer, and records each call. */
function stubFetch(answer: () => Response): Call[] {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: new Headers(init.headers),
        body: new URLSearchParams(typeof init.body === 'string' ? init.body : ''),
      })
      return answer()
    }),
  )
  return calls
}

const ok = (body: object) => () => new Response(JSON.stringify(body), { status: 200 })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Stripe client', () => {
  test('creates the Checkout session with the parameters of the contract', async () => {
    const calls = stubFetch(ok(SESSION))

    const session = await createStripe(KEY).createSession(INPUT)

    expect(session).toEqual(SESSION)
    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call?.url).toBe('https://api.stripe.com/v1/checkout/sessions')
    expect(call?.method).toBe('POST')
    expect(Object.fromEntries(call?.body ?? [])).toEqual({
      mode: 'payment',
      customer: 'cus_test_one',
      'line_items[0][price]': 'price_test_discovery',
      'line_items[0][quantity]': '1',
      client_reference_id: USER,
      'metadata[offer]': 'discovery',
      'metadata[user_id]': USER,
      'metadata[checkout_id]': CHECKOUT,
      locale: 'fr',
      'invoice_creation[enabled]': 'true',
      'automatic_tax[enabled]': 'true',
      billing_address_collection: 'required',
      'tax_id_collection[enabled]': 'true',
      'customer_update[name]': 'auto',
      'customer_update[address]': 'auto',
      success_url: 'https://app.example.test/paiement?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://app.example.test/offres?paiement=annule',
    })
  })

  test('sends the key, the pinned version, a form body and the idempotency key', async () => {
    const calls = stubFetch(ok(SESSION))

    await createStripe(KEY).createSession(INPUT)

    const headers = calls[0]?.headers
    expect(headers?.get('Authorization')).toBe(`Bearer ${KEY}`)
    expect(headers?.get('Stripe-Version')).toBe(STRIPE_VERSION)
    expect(headers?.get('Content-Type')).toBe('application/x-www-form-urlencoded')
    expect(headers?.get('Idempotency-Key')).toBe(`checkout:${CHECKOUT}`)
  })

  test('never sends an amount: the price is the only thing that sets it', async () => {
    const calls = stubFetch(ok(SESSION))
    // A caller that slips extra fields in, as a client body would.
    const tainted = { ...INPUT, amount: 1, unit_amount: 1, price_data: { unit_amount: 1 } }

    await createStripe(KEY).createSession(tainted as SessionInput)

    const keys = [...(calls[0]?.body.keys() ?? [])]
    expect(keys.filter((key) => /amount|price_data/.test(key))).toEqual([])
  })

  test('creates one customer per user, with an idempotency key and the user in metadata', async () => {
    const calls = stubFetch(ok({ id: 'cus_test_one' }))

    await expect(createStripe(KEY).createCustomer(USER)).resolves.toBe('cus_test_one')

    const [call] = calls
    expect(call?.url).toBe('https://api.stripe.com/v1/customers')
    expect(call?.method).toBe('POST')
    expect(call?.headers.get('Idempotency-Key')).toBe(`customer:${USER}`)
    expect(Object.fromEntries(call?.body ?? [])).toEqual({ 'metadata[user_id]': USER })
  })

  test('reads the prices by lookup key', async () => {
    const price = {
      id: 'price_test_discovery',
      active: true,
      currency: 'eur',
      type: 'one_time',
      lookup_key: 'discovery',
      metadata: { credits: '10' },
    }
    const calls = stubFetch(ok({ data: [price] }))

    await expect(createStripe(KEY).listPrices(['discovery'])).resolves.toEqual([price])

    const url = new URL(calls[0]?.url ?? '')
    expect(`${url.origin}${url.pathname}`).toBe('https://api.stripe.com/v1/prices')
    expect(calls[0]?.method).toBe('GET')
    expect(url.searchParams.getAll('lookup_keys[]')).toEqual(['discovery'])
    expect(url.searchParams.get('active')).toBe('true')
  })

  test('retrieves a session by its ID', async () => {
    const calls = stubFetch(ok({ ...SESSION, status: 'expired', url: null }))

    await expect(createStripe(KEY).retrieveSession('cs_test_one')).resolves.toEqual({
      ...SESSION,
      status: 'expired',
      url: null,
    })
    expect(calls[0]?.url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_test_one')
    expect(calls[0]?.method).toBe('GET')
  })

  test('lists every subscription of the customer, whatever its status', async () => {
    const listed = { id: 'sub_test_one', status: 'past_due' }
    const calls = stubFetch(ok({ object: 'list', data: [listed], has_more: false }))

    await expect(createStripe(KEY).listSubscriptions('cus_test_one')).resolves.toEqual([listed])
    const url = new URL(calls[0]?.url ?? '')
    expect(`${url.origin}${url.pathname}`).toBe('https://api.stripe.com/v1/subscriptions')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      customer: 'cus_test_one',
      status: 'all',
      limit: '10',
    })
    expect(calls[0]?.method).toBe('GET')
  })

  test('cancels a subscription at once, with an idempotency key of the duplicate', async () => {
    const canceled = { id: 'sub_test_one', status: 'canceled' }
    const calls = stubFetch(ok(canceled))

    await expect(createStripe(KEY).cancelSubscription('sub_test_one')).resolves.toEqual(canceled)
    expect(calls[0]?.url).toBe('https://api.stripe.com/v1/subscriptions/sub_test_one')
    expect(calls[0]?.method).toBe('DELETE')
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('duplicate:sub_test_one')
    expect(calls[0]?.headers.get('Stripe-Version')).toBe(STRIPE_VERSION)
  })

  test('an error throws its status only, never the body', async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: { message: 'No such customer: cus_secret' } }), {
          status: 400,
        }),
    )

    const error = await createStripe(KEY)
      .createCustomer(USER)
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('stripe_status_400')
  })
})
