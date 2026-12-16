import { createClient, FunctionsHttpError } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import {
  chooseCustomerPayments,
  simulatedClosings,
} from '../../supabase/functions/_shared/payments.ts'
import {
  handleDeleteAccount,
  type AccountBilling,
  type Bucket,
  type Store,
  type StoredFile,
} from '../../supabase/functions/delete-account/delete.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import {
  billingStore,
  deliver,
  eventBody,
  fakePayments,
  IGNORED,
  linkCustomer,
  monthFrom,
  newSubscriptionId,
  nowSeconds,
  simulatedPlans,
  subscription,
} from './support/stripe-billing'
import { newTestEmail } from './support/sweep'

const FUNCTION = 'delete-account'
const STRIPE = 'https://api.stripe.com/v1'
const CUSTOMER = 'cus_test_deleted'
const STRIPE_ENV: Record<string, string> = {
  STRIPE_SECRET_KEY: 'sk_test_not_a_real_key', // gitleaks:allow
  STRIPE_MODE: 'test',
}
const UNAVAILABLE = { status: 503, body: { error: 'payments_unavailable' } }
const DELETED = { status: 200, body: { deleted: true } }

let db: Client
let actors: TestActors
const extraUsers: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await db.query('delete from auth.users where id = any($1::uuid[])', [extraUsers])
  await actors?.cleanup()
  await db.end()
})

/** An unsigned token with a fresh password sign-in: the fake store stands for the verification. */
function token(): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const amr = [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) - 60 }]
  return `${part({ alg: 'none' })}.${part({ sub: 'owner', amr })}.signature`
}

const request = () =>
  new Request(`https://functions.example.test/${FUNCTION}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'X-Garage-Owner': 'owner' },
  })

/**
 * What happened, in order: the Stripe calls (`GET /subscriptions`), and the steps of the store
 * (`remove`, `deleteUser`).
 */
type Log = string[]

/** A user `owner` with one file, its billing rows, and the steps of the deletion in `log`. */
function fakeAccount(log: Log, billing: { customer: string | null; openSessions?: string[] }) {
  const state = {
    user: true,
    files: [{ bucket: 'raw-uploads', name: 'owner/photo' }] as StoredFile[],
    customer: billing.customer,
    openSessions: billing.openSessions ?? [],
  }
  const store: Store = {
    findUser: async () => (state.user ? 'owner' : null),
    hasProcessingVehicle: async () => false,
    listFiles: async () => [...state.files],
    remove: async (bucket: Bucket, names: string[]) => {
      log.push('remove')
      state.files = state.files.filter((f) => f.bucket !== bucket || !names.includes(f.name))
    },
    deleteUser: async () => {
      log.push('deleteUser')
      state.user = false
    },
  }
  const accountBilling = (env: Record<string, string> = STRIPE_ENV): AccountBilling => ({
    store: {
      billingOf: async () => ({ customer: state.customer, openSessions: [...state.openSessions] }),
    },
    payments: chooseCustomerPayments((name) => env[name]),
  })
  return { store, state, billing: accountBilling }
}

interface FakeSubscription {
  id: string
  status: string
}

interface StripeCall {
  method: string
  path: string
  search: URLSearchParams
  headers: Headers
}

/**
 * Stripe behind the real client: only the network is fake. `subscriptions` are those of `CUSTOMER`,
 * `sessions` the Checkout sessions by ID. `fail` answers instead, when it returns a response.
 */
function fakeStripe(log: Log) {
  const calls: StripeCall[] = []
  const subscriptions = new Map<string, FakeSubscription>()
  const sessions = new Map<string, string>()
  const control: { fail?: (call: StripeCall) => Response | Error | undefined } = {}
  const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status })
  const missing = () =>
    reply({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404)
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!url.href.startsWith(STRIPE)) throw new Error(`unexpected host ${url.host}`)
    const call = {
      method: init.method ?? 'GET',
      path: url.pathname.replace('/v1', ''),
      search: url.searchParams,
      headers: new Headers(init.headers),
    }
    calls.push(call)
    log.push(`${call.method} ${call.path}`)
    const failure = control.fail?.(call)
    if (failure instanceof Error) throw failure
    if (failure) return failure
    if (call.method === 'GET' && call.path === '/subscriptions') {
      const data = url.searchParams.get('customer') === CUSTOMER ? [...subscriptions.values()] : []
      return reply({ object: 'list', data, has_more: false })
    }
    const subscriptionId = /^\/subscriptions\/([^/]+)$/.exec(call.path)?.[1]
    if (call.method === 'DELETE' && subscriptionId) {
      const found = subscriptions.get(subscriptionId)
      if (!found) return missing()
      found.status = 'canceled'
      return reply({ id: subscriptionId, object: 'subscription', status: 'canceled' })
    }
    const sessionId = /^\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(call.path)
    if (sessionId?.[1]) {
      const status = sessions.get(sessionId[1])
      if (!status) return missing()
      if (call.method === 'POST' && sessionId[2]) {
        if (status !== 'open') {
          return reply(
            { error: { type: 'invalid_request_error', code: 'checkout_session_expired' } },
            400,
          )
        }
        sessions.set(sessionId[1], 'expired')
        return reply({ id: sessionId[1], status: 'expired', url: null, expires_at: 0 })
      }
      return reply({ id: sessionId[1], status, url: null, expires_at: 0 })
    }
    return reply({ error: { type: 'invalid_request_error' } }, 400)
  })
  const stripeCalls = () => calls.map(({ method, path }) => `${method} ${path}`)
  return { calls, stripeCalls, subscriptions, sessions, control }
}

async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as unknown }
}

describe('an active subscription', () => {
  test('is cancelled at once, before any file or user is deleted', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.subscriptions.set('sub_test_active', { id: 'sub_test_active', status: 'active' })
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(log).toEqual([
      'GET /subscriptions',
      'DELETE /subscriptions/sub_test_active',
      'remove',
      'deleteUser',
    ])
    const [list, cancel] = stripe.calls
    expect(Object.fromEntries(list?.search ?? [])).toEqual({
      customer: CUSTOMER,
      status: 'all',
      limit: '100',
    })
    expect(cancel?.headers.get('Idempotency-Key')).toBe('delete-account:sub_test_active')
    expect(stripe.subscriptions.get('sub_test_active')?.status).toBe('canceled')
    expect(state.user).toBe(false)
  })

  test('every non-ended status is cancelled, and an ended one is left', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    const statuses = ['active', 'past_due', 'unpaid', 'incomplete', 'trialing', 'paused']
    for (const status of [...statuses, 'canceled', 'incomplete_expired']) {
      stripe.subscriptions.set(`sub_test_${status}`, { id: `sub_test_${status}`, status })
    }
    const { store, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(
      stripe
        .stripeCalls()
        .filter((call) => call.startsWith('DELETE'))
        .sort(),
    ).toEqual(statuses.map((status) => `DELETE /subscriptions/sub_test_${status}`).sort())
  })

  test('a subscription in Stripe without a row yet is cancelled', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    // The webhook has not stored it yet: only Stripe knows it.
    stripe.subscriptions.set('sub_test_in_flight', {
      id: 'sub_test_in_flight',
      status: 'incomplete',
    })
    const { store, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(log.indexOf('DELETE /subscriptions/sub_test_in_flight')).toBeGreaterThanOrEqual(0)
    expect(log.indexOf('DELETE /subscriptions/sub_test_in_flight')).toBeLessThan(
      log.indexOf('remove'),
    )
  })
})

describe('nothing to cancel', () => {
  test('without a Stripe customer, Stripe is not called', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    const { store, state, billing } = fakeAccount(log, { customer: null })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(stripe.calls).toEqual([])
    expect(state.user).toBe(false)
  })

  test('without a Stripe customer, payments that are not configured do not stop the deletion', async () => {
    const log: Log = []
    fakeStripe(log)
    const { store, state, billing } = fakeAccount(log, { customer: null })

    expect(await answer(await handleDeleteAccount(request(), store, billing({})))).toEqual(DELETED)
    expect(state.user).toBe(false)
  })

  test('a customer without a subscription: no cancellation, and the deletion completes', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(stripe.stripeCalls()).toEqual(['GET /subscriptions'])
    expect(state.user).toBe(false)
  })

  test('a subscription already cancelled is not cancelled again', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.subscriptions.set('sub_test_gone', { id: 'sub_test_gone', status: 'canceled' })
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(stripe.stripeCalls()).toEqual(['GET /subscriptions'])
    expect(state.user).toBe(false)
  })

  test('a cancellation that answers 404 resource_missing counts as done', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.subscriptions.set('sub_test_missing', { id: 'sub_test_missing', status: 'active' })
    stripe.control.fail = ({ method }) =>
      method === 'DELETE'
        ? new Response(
            JSON.stringify({ error: { type: 'invalid_request_error', code: 'resource_missing' } }),
            { status: 404 },
          )
        : undefined
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)
    expect(state.user).toBe(false)
  })
})

describe('open Checkout sessions', () => {
  test('are expired after the cancellation, before the deletion', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.subscriptions.set('sub_test_active', { id: 'sub_test_active', status: 'active' })
    stripe.sessions.set('cs_test_open', 'open')
    const { store, billing } = fakeAccount(log, {
      customer: CUSTOMER,
      openSessions: ['cs_test_open'],
    })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)

    expect(log).toEqual([
      'GET /subscriptions',
      'DELETE /subscriptions/sub_test_active',
      'POST /checkout/sessions/cs_test_open/expire',
      'remove',
      'deleteUser',
    ])
    expect(stripe.sessions.get('cs_test_open')).toBe('expired')
  })

  test.each(['expired', 'complete'])('a session already %s counts as done', async (status) => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.sessions.set('cs_test_closed', status)
    const { store, state, billing } = fakeAccount(log, {
      customer: CUSTOMER,
      openSessions: ['cs_test_closed'],
    })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)
    expect(state.user).toBe(false)
  })

  test('a session that cannot be expired stops the deletion', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.sessions.set('cs_test_open', 'open')
    stripe.control.fail = ({ path }) =>
      path.endsWith('/expire') ? new Response('{}', { status: 500 }) : undefined
    const { store, state, billing } = fakeAccount(log, {
      customer: CUSTOMER,
      openSessions: ['cs_test_open'],
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(
      UNAVAILABLE,
    )
    expect(state.user).toBe(true)
    expect(state.files.length).toBe(1)
  })
})

describe('Stripe unavailable', () => {
  test.each([
    [
      'the list fails',
      (call: StripeCall) =>
        call.method === 'GET' ? new Response('{}', { status: 500 }) : undefined,
    ],
    [
      'the cancellation fails',
      (call: StripeCall) =>
        call.method === 'DELETE'
          ? new Response(JSON.stringify({ error: { message: 'secret detail' } }), { status: 500 })
          : undefined,
    ],
    [
      'a call times out',
      () => new DOMException('The signal has been aborted', 'TimeoutError') as unknown as Error,
    ],
  ])('%s: 503, nothing is deleted, and a retry succeeds once Stripe answers', async (_, fail) => {
    const log: Log = []
    const stripe = fakeStripe(log)
    stripe.subscriptions.set('sub_test_active', { id: 'sub_test_active', status: 'active' })
    stripe.control.fail = fail
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(
      UNAVAILABLE,
    )
    expect(log).not.toContain('remove')
    expect(log).not.toContain('deleteUser')
    expect(state.user).toBe(true)
    expect(state.files.length).toBe(1)
    // A code only: no Stripe message.
    expect(logged.mock.calls).toEqual([
      [JSON.stringify({ error: 'payments_unavailable', status: 503 })],
    ])

    stripe.control.fail = undefined
    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)
    expect(stripe.subscriptions.get('sub_test_active')?.status).toBe('canceled')
    expect(state.user).toBe(false)
    expect(state.files).toEqual([])
  })

  test('the Stripe calls carry a timeout', async () => {
    const log: Log = []
    const signals: unknown[] = []
    const stripe = fakeStripe(log)
    const faked = globalThis.fetch
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
      signals.push(init.signal)
      return faked(input, init)
    })
    stripe.subscriptions.set('sub_test_active', { id: 'sub_test_active', status: 'active' })
    const { store, billing } = fakeAccount(log, { customer: CUSTOMER })

    expect(await answer(await handleDeleteAccount(request(), store, billing()))).toEqual(DELETED)
    expect(signals.length).toBe(2)
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal)
  })

  test('a customer while payments are not configured: 503, and nothing is deleted', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    const { store, state, billing } = fakeAccount(log, { customer: CUSTOMER })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await answer(await handleDeleteAccount(request(), store, billing({})))).toEqual(
      UNAVAILABLE,
    )
    expect(stripe.calls).toEqual([])
    expect(state.user).toBe(true)
    expect(state.files.length).toBe(1)
  })
})

describe('the simulated provider', () => {
  test('records the closing of the customer, without network', async () => {
    const log: Log = []
    const stripe = fakeStripe(log)
    const { store, state, billing } = fakeAccount(log, {
      customer: 'cus_sim_closed',
      openSessions: ['cs_sim_closed'],
    })
    const simulated = billing({ PAYMENT_PROVIDER: 'simulated' })

    expect(await answer(await handleDeleteAccount(request(), store, simulated))).toEqual(DELETED)
    expect(stripe.calls).toEqual([])
    expect(state.user).toBe(false)
    expect(simulatedClosings).toContainEqual({
      customer: 'cus_sim_closed',
      sessions: ['cs_sim_closed'],
    })
  })
})

describe('the function on the local stack', () => {
  test('deletes a customer with an open Checkout session, through the simulated provider', async () => {
    const { apiUrl, publishableKey } = inject('stack')
    const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
    const created = await actors.admin.auth.admin.createUser({
      ...credentials,
      email_confirm: true,
    })
    if (created.error) throw created.error
    const { id } = created.data.user
    extraUsers.push(id)
    await linkCustomer(db, id)
    await db.query(
      `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
      values ($1, 'starter', 30, $2, 'open')`,
      [id, `cs_sim_${id.replaceAll('-', '')}`],
    )
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const signedIn = await client.auth.signInWithPassword(credentials)
    if (signedIn.error) throw signedIn.error

    const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
      method: 'POST',
      headers: { 'X-Garage-Owner': id },
    })
    if (error instanceof FunctionsHttpError) {
      const response = error.context as Response
      throw new Error(`${response.status} ${await response.text()}`)
    }
    if (error) throw error

    expect(data).toEqual({ deleted: true })
    const { rows } = await db.query('select 1 from auth.users where id = $1', [id])
    expect(rows).toEqual([])
  })
})

describe('the later customer.subscription.deleted event', () => {
  test('is ignored, as its customer is unknown, and grants nothing', async () => {
    const created = await actors.admin.auth.admin.createUser({
      email: newTestEmail(),
      password: crypto.randomUUID(),
      email_confirm: true,
    })
    if (created.error) throw created.error
    const { id } = created.data.user
    extraUsers.push(id)
    const customer = await linkCustomer(db, id)
    // The account is deleted: its garage profile and its customer link go with it.
    await db.query('delete from auth.users where id = $1', [id])

    const plans = await simulatedPlans()
    const fake = fakePayments(plans)
    const subscriptionId = newSubscriptionId()
    const ended = subscription({
      id: subscriptionId,
      customer,
      plan: 'starter',
      status: 'canceled',
      period: monthFrom(nowSeconds()),
    })
    fake.stripe.set(subscriptionId, ended)

    expect(
      await deliver(eventBody('customer.subscription.deleted', ended), {
        payments: fake.payments,
        store: billingStore(actors.admin),
      }),
    ).toEqual(IGNORED)

    expect(fake.cancels).toEqual([])
    const subscriptions = await db.query(
      'select 1 from public.subscriptions where stripe_subscription_id = $1',
      [subscriptionId],
    )
    expect(subscriptions.rows).toEqual([])
    const ledger = await db.query('select 1 from public.credit_ledger where reference like $1', [
      `%${subscriptionId}%`,
    ])
    expect(ledger.rows).toEqual([])
  })
})
