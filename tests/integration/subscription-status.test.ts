import { createClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { choosePayments, type PlanPrice } from '../../supabase/functions/_shared/payments.ts'
import { handleCheckout, type Store } from '../../supabase/functions/checkout/checkout.ts'
import type { BillingStore } from '../../supabase/functions/stripe-webhook/webhook.ts'
import { createTestActors, type TestActors } from './support/actors'
import { checkoutStore, fakeStripe } from './support/checkout'
import { openDatabase } from './support/database'
import {
  billingStore,
  deliver,
  eventBody,
  fakePayments,
  IGNORED,
  invoice,
  linkCustomer,
  monthFrom,
  newSubscriptionId,
  nowSeconds,
  type Period,
  type Plan,
  RECEIVED,
  SECRET,
  simulatedPlans,
  subscription,
} from './support/stripe-billing'
import { newTestEmail } from './support/sweep'

const ORIGIN = 'http://127.0.0.1:4173'
const ENV: Record<string, string> = {
  APP_ORIGINS: ORIGIN,
  STRIPE_SECRET_KEY: 'sk_test_not_a_real_key', // gitleaks:allow
  STRIPE_MODE: 'test',
  STRIPE_WEBHOOK_SECRET: SECRET,
}
const get = (name: string) => ENV[name]

interface User {
  id: string
  token: string
}

interface LedgerRow {
  amount: number
  source: string
  expires_at: Date | null
  reference: string
}

interface SubscriptionRow {
  stripe_subscription_id: string
  status: string
  cancel_at_period_end: boolean
  current_period_end: Date
}

const NON_ENDED = ['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused']

let db: Client
let actors: TestActors
let plans: Record<Plan, PlanPrice>
let billing: BillingStore
let store: Store
const extraUsers: string[] = []

async function newUser(): Promise<User> {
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
  return { id, token: data.session.access_token }
}

/**
 * A user with a Stripe customer, the fake port of the webhook, and `state` to build a subscription of
 * theirs. `hold` makes Stripe hold a subscription as `state` says.
 */
async function newSubscriber() {
  const user = await newUser()
  const customer = await linkCustomer(db, user.id)
  const fake = fakePayments(plans)
  const period = monthFrom(nowSeconds())
  const state = (
    id: string,
    changes: Partial<Parameters<typeof subscription>[0]> = {},
  ): ReturnType<typeof subscription> =>
    subscription({ id, customer, plan: 'starter', status: 'active', period, ...changes })
  const hold = (id: string, changes: Partial<Parameters<typeof subscription>[0]> = {}) => {
    const held = state(id, changes)
    fake.stripe.set(id, held)
    return held
  }
  const port = { payments: fake.payments, store: billing }
  /** Delivers a subscription event: the state comes from what Stripe holds. */
  const sync = (type: string, id: string) => deliver(eventBody(type, state(id)), port)
  const pay = (id: string, paid: Period, billingReason = 'subscription_create') => {
    const body = invoice({
      customer,
      subscription: id,
      price: plans.starter,
      period: paid,
      billingReason,
    })
    return { body, delivered: deliver(eventBody('invoice.paid', body), port) }
  }
  return { user, customer, period, state, hold, sync, pay, port, ...fake }
}

async function ledgerOf(userId: string): Promise<LedgerRow[]> {
  const { rows } = await db.query<LedgerRow>(
    `select amount, source, expires_at, reference from public.credit_ledger
    where user_id = $1 order by created_at, reference`,
    [userId],
  )
  return rows
}

async function balancesOf(userId: string) {
  const { rows } = await db.query<{ trial: number; purchase: number; subscription: number }>(
    'select trial, purchase, subscription from public.credit_balances where user_id = $1',
    [userId],
  )
  return rows[0]
}

async function subscriptionsOf(userId: string): Promise<SubscriptionRow[]> {
  const { rows } = await db.query<SubscriptionRow>(
    `select stripe_subscription_id, status, cancel_at_period_end, current_period_end
    from public.subscriptions where user_id = $1 order by created_at, id`,
    [userId],
  )
  return rows
}

async function sessionsOf(userId: string) {
  const { rows } = await db.query<{ offer: string; status: string }>(
    `select offer, status from public.checkout_sessions where user_id = $1 order by created_at, id`,
    [userId],
  )
  return rows
}

/** A Discovery purchase already granted: a credit that never expires. */
async function addPurchase(userId: string) {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, expires_at, reference)
    values ($1, 10, 'purchase', 'grant', null, $2)`,
    [userId, `checkout:cs_test_${crypto.randomUUID().replaceAll('-', '')}`],
  )
}

function request(user: User, offer: string): Request {
  return new Request('https://functions.example.test/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.token}`,
      Origin: ORIGIN,
    },
    body: JSON.stringify({ offer }),
  })
}

async function checkout(user: User, offer: string) {
  const response = await handleCheckout(request(user, offer), store, choosePayments(get), get)
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

const at = (seconds: number) => new Date(seconds * 1000)

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  plans = await simulatedPlans()
  billing = billingStore(actors.admin)
  store = checkoutStore(actors.admin)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('a failed renewal', () => {
  test('past_due: the row shows it, no entry is added, and the other credits keep their balance', async () => {
    const { user, period, hold, sync, pay } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id)
    await sync('customer.subscription.created', id)
    expect(await pay(id, period).delivered).toEqual(RECEIVED)
    await addPurchase(user.id)
    const ledger = await ledgerOf(user.id)
    const balances = await balancesOf(user.id)
    expect(balances).toEqual({ trial: 1, purchase: 10, subscription: plans.starter.credits })

    hold(id, { status: 'past_due' })
    expect(await sync('customer.subscription.updated', id)).toEqual(RECEIVED)

    expect(await subscriptionsOf(user.id)).toMatchObject([{ status: 'past_due' }])
    expect(await ledgerOf(user.id)).toEqual(ledger)
    expect(await balancesOf(user.id)).toEqual(balances)
    // The credits of the period expire at their own date, whatever the status.
    expect(ledger.filter(({ source }) => source === 'subscription')).toMatchObject([
      { expires_at: at(period.end) },
    ])
  })

  test('the failed invoice itself grants nothing', async () => {
    const { user, customer, period, hold, sync, port } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'past_due' })
    await sync('customer.subscription.updated', id)
    const ledger = await ledgerOf(user.id)
    const failed = invoice({
      customer,
      subscription: id,
      price: plans.starter,
      period: monthFrom(period.end),
      billingReason: 'subscription_cycle',
      status: 'open',
    })

    expect(await deliver(eventBody('invoice.payment_failed', failed), port)).toEqual(IGNORED)
    expect(await deliver(eventBody('invoice.paid', failed), port)).toEqual(IGNORED)

    expect(await ledgerOf(user.id)).toEqual(ledger)
  })

  test('a retry that succeeds grants the period once, and the row becomes active', async () => {
    const { user, period, hold, sync, pay, port } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'past_due' })
    await sync('customer.subscription.updated', id)
    const next = monthFrom(period.end)

    const retry = pay(id, next, 'subscription_cycle')
    expect(await retry.delivered).toEqual(RECEIVED)
    // Stripe delivers the same event again.
    expect(await deliver(eventBody('invoice.paid', retry.body), port)).toEqual(RECEIVED)
    hold(id, { status: 'active', period: next })
    expect(await sync('customer.subscription.updated', id)).toEqual(RECEIVED)

    const granted = (await ledgerOf(user.id)).filter(({ source }) => source === 'subscription')
    expect(granted).toEqual([
      {
        amount: plans.starter.credits,
        source: 'subscription',
        expires_at: at(next.end),
        reference: `invoice:${retry.body.id}`,
      },
    ])
    expect(await subscriptionsOf(user.id)).toMatchObject([
      { status: 'active', current_period_end: at(next.end) },
    ])
  })

  test('unpaid: the row shows it, and nothing is granted', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'past_due' })
    await sync('customer.subscription.updated', id)
    const ledger = await ledgerOf(user.id)

    hold(id, { status: 'unpaid' })
    expect(await sync('customer.subscription.updated', id)).toEqual(RECEIVED)

    expect(await subscriptionsOf(user.id)).toMatchObject([{ status: 'unpaid' }])
    expect(await ledgerOf(user.id)).toEqual(ledger)
  })

  test('canceled after the last retry: the row shows it, and nothing is granted', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'past_due' })
    await sync('customer.subscription.updated', id)
    const ledger = await ledgerOf(user.id)

    hold(id, { status: 'canceled' })
    expect(await sync('customer.subscription.deleted', id)).toEqual(RECEIVED)

    expect(await subscriptionsOf(user.id)).toMatchObject([{ status: 'canceled' }])
    expect(await ledgerOf(user.id)).toEqual(ledger)
  })
})

describe('cancellation', () => {
  test('in the portal: cancel_at_period_end, the status stays active, and the credits stay until the end', async () => {
    const { user, period, hold, sync, pay } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id)
    await sync('customer.subscription.created', id)
    await pay(id, period).delivered

    hold(id, { cancelAtPeriodEnd: true })
    expect(await sync('customer.subscription.updated', id)).toEqual(RECEIVED)

    expect(await subscriptionsOf(user.id)).toMatchObject([
      { status: 'active', cancel_at_period_end: true, current_period_end: at(period.end) },
    ])
    expect((await balancesOf(user.id))?.subscription).toBe(plans.starter.credits)
    const granted = (await ledgerOf(user.id)).filter(({ source }) => source === 'subscription')
    expect(granted).toMatchObject([{ expires_at: at(period.end) }])
  })

  test('a cancel_at date also schedules the cancellation', async () => {
    const { user, period, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { cancelAt: period.end })

    await sync('customer.subscription.updated', id)

    expect(await subscriptionsOf(user.id)).toMatchObject([
      { status: 'active', cancel_at_period_end: true },
    ])
  })

  test('withdrawn: cancel_at_period_end is false again', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { cancelAtPeriodEnd: true })
    await sync('customer.subscription.updated', id)

    hold(id)
    expect(await sync('customer.subscription.updated', id)).toEqual(RECEIVED)

    expect(await subscriptionsOf(user.id)).toMatchObject([
      { status: 'active', cancel_at_period_end: false },
    ])
  })

  test('deleted: the row is canceled, and the user may subscribe again', async () => {
    const { user, customer, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { cancelAtPeriodEnd: true })
    await sync('customer.subscription.created', id)

    hold(id, { status: 'canceled' })
    expect(await sync('customer.subscription.deleted', id)).toEqual(RECEIVED)
    expect(await subscriptionsOf(user.id)).toMatchObject([{ status: 'canceled' }])

    const stripe = fakeStripe()
    stripe.subscriptions.set(customer, [{ id, status: 'canceled' }])
    const answer = await checkout(user, 'pro')

    expect(answer.status).toBe(200)
    expect(stripe.created()).toHaveLength(1)
  })
})

describe('one subscription per user at checkout', () => {
  test.each(['starter', 'pro'])(
    'a non-ended row: %s answers 409 already_subscribed, and no session is created',
    async (offer) => {
      const { user, hold, sync } = await newSubscriber()
      const id = newSubscriptionId()
      hold(id, { status: 'past_due' })
      await sync('customer.subscription.updated', id)
      const stripe = fakeStripe()

      expect(await checkout(user, offer)).toEqual({
        status: 409,
        body: { error: 'already_subscribed' },
      })

      expect(stripe.created()).toEqual([])
      expect(await sessionsOf(user.id)).toEqual([])
    },
  )

  test('a scheduled cancellation still blocks a new subscription until the end', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { cancelAtPeriodEnd: true })
    await sync('customer.subscription.updated', id)
    const stripe = fakeStripe()

    expect(await checkout(user, 'pro')).toEqual({
      status: 409,
      body: { error: 'already_subscribed' },
    })
    expect(stripe.created()).toEqual([])
  })

  test.each(NON_ENDED)(
    'a %s subscription in Stripe, not yet synced: 409 already_subscribed, and no session',
    async (status) => {
      const { user, customer } = await newSubscriber()
      const stripe = fakeStripe()
      stripe.subscriptions.set(customer, [
        { id: newSubscriptionId(), status: 'canceled' },
        { id: newSubscriptionId(), status },
      ])

      expect(await checkout(user, 'starter')).toEqual({
        status: 409,
        body: { error: 'already_subscribed' },
      })

      expect(stripe.created()).toEqual([])
      const listed = stripe.calls.filter(({ path }) => path === '/subscriptions')
      expect(listed).toHaveLength(1)
      expect(listed[0]?.method).toBe('GET')
      expect(Object.fromEntries(listed[0]?.search ?? [])).toEqual({
        customer,
        status: 'all',
        limit: '10',
      })
      // The reservation is released: a later request is not busy.
      expect((await sessionsOf(user.id)).map(({ status: row }) => row)).toEqual(['failed'])
    },
  )

  test('only ended subscriptions in Stripe: the session is created', async () => {
    const { user, customer } = await newSubscriber()
    const stripe = fakeStripe()
    stripe.subscriptions.set(customer, [
      { id: newSubscriptionId(), status: 'canceled' },
      { id: newSubscriptionId(), status: 'incomplete_expired' },
    ])

    expect((await checkout(user, 'starter')).status).toBe(200)
    expect(stripe.created()).toHaveLength(1)
  })

  test('Discovery is not refused by a subscription', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id)
    await sync('customer.subscription.created', id)
    const stripe = fakeStripe()

    expect((await checkout(user, 'discovery')).status).toBe(200)
    expect(stripe.created()).toHaveLength(1)
  })

  test('starter and pro in parallel: at most one session is created', async () => {
    const { user } = await newSubscriber()
    const stripe = fakeStripe({ slow: 200 })

    const answers = await Promise.all([checkout(user, 'starter'), checkout(user, 'pro')])

    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(answers.find(({ status }) => status === 409)?.body).toEqual({ error: 'checkout_busy' })
    expect(stripe.created()).toHaveLength(1)
    const active = (await sessionsOf(user.id)).filter(({ status }) =>
      ['creating', 'open'].includes(status),
    )
    expect(active).toHaveLength(1)
  })

  test('a session open for starter: pro is busy, starter is reused', async () => {
    const { user } = await newSubscriber()
    const stripe = fakeStripe()
    const first = await checkout(user, 'starter')
    expect(first.status).toBe(200)

    expect(await checkout(user, 'pro')).toEqual({ status: 409, body: { error: 'checkout_busy' } })
    expect(await checkout(user, 'starter')).toEqual({
      status: 200,
      body: { url: first.body.url, reused: true },
    })
    expect(stripe.created()).toHaveLength(1)
  })
})

describe('two subscriptions paid anyway', () => {
  test('the second one synced is cancelled at once; its credits stay; one non-ended row remains', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { user, customer, period, hold, sync, pay, cancels } = await newSubscriber()
    const first = newSubscriptionId()
    const second = newSubscriptionId()
    hold(first)
    await sync('customer.subscription.created', first)
    hold(second)
    await pay(second, period).delivered

    expect(await sync('customer.subscription.created', second)).toEqual(RECEIVED)

    expect(cancels).toEqual([second])
    const rows = await subscriptionsOf(user.id)
    expect(
      rows.map(({ stripe_subscription_id, status }) => [stripe_subscription_id, status]),
    ).toEqual([
      [first, 'active'],
      [second, 'canceled'],
    ])
    expect(rows.filter(({ status }) => NON_ENDED.includes(status))).toHaveLength(1)
    expect((await balancesOf(user.id))?.subscription).toBe(plans.starter.credits)
    // Reported by its code only: no user, customer or subscription.
    const logged = errors.mock.calls.map((call) => String(call[0]))
    expect(logged.some((line) => line.includes('duplicate_subscription'))).toBe(true)
    for (const line of logged) {
      expect(line).not.toContain(user.id)
      expect(line).not.toContain(customer)
      expect(line).not.toContain(second)
    }
  })

  test('the newer one is cancelled even when the older one is synced last', async () => {
    const { user, hold, sync, cancels } = await newSubscriber()
    const older = newSubscriptionId()
    const newer = newSubscriptionId()
    hold(older)
    hold(newer)
    // The older row is stored first, as the first subscription was.
    await billing.syncSubscription({
      owner: user.id,
      subscription: older,
      plan: 'starter',
      status: 'active',
      periodEnd: new Date(Date.now() + 1000 * 60 * 60),
      cancelAtPeriodEnd: false,
      syncedAt: new Date(Date.now() - 60_000),
    })
    await billing.syncSubscription({
      owner: user.id,
      subscription: newer,
      plan: 'starter',
      status: 'active',
      periodEnd: new Date(Date.now() + 1000 * 60 * 60),
      cancelAtPeriodEnd: false,
      syncedAt: new Date(Date.now() - 60_000),
    })

    expect(await sync('customer.subscription.updated', older)).toEqual(RECEIVED)

    expect(cancels).toEqual([newer])
    expect(
      (await subscriptionsOf(user.id)).map(({ stripe_subscription_id, status }) => [
        stripe_subscription_id,
        status,
      ]),
    ).toEqual([
      [older, 'active'],
      [newer, 'canceled'],
    ])
  })

  test('an ended older subscription is not a duplicate', async () => {
    const { user, hold, sync, cancels } = await newSubscriber()
    const older = newSubscriptionId()
    const newer = newSubscriptionId()
    hold(older, { status: 'canceled' })
    await sync('customer.subscription.deleted', older)
    hold(newer)

    expect(await sync('customer.subscription.created', newer)).toEqual(RECEIVED)

    expect(cancels).toEqual([])
    expect((await subscriptionsOf(user.id)).map(({ status }) => status)).toEqual([
      'canceled',
      'active',
    ])
  })

  test('the cancellation fails at the port: 500, so Stripe retries; the retry cancels it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { user, hold, sync, cancels, failCancels } = await newSubscriber()
    const first = newSubscriptionId()
    const second = newSubscriptionId()
    hold(first)
    await sync('customer.subscription.created', first)
    hold(second)
    failCancels(true)

    expect(await sync('customer.subscription.created', second)).toEqual({
      status: 500,
      body: { error: 'unexpected' },
    })
    expect(
      (await subscriptionsOf(user.id)).filter(({ status }) => NON_ENDED.includes(status)),
    ).toHaveLength(2)

    failCancels(false)
    expect(await sync('customer.subscription.created', second)).toEqual(RECEIVED)

    expect(cancels).toEqual([second, second])
    expect(
      (await subscriptionsOf(user.id)).filter(({ status }) => NON_ENDED.includes(status)),
    ).toHaveLength(1)
  })
})

describe('the database', () => {
  const insertSession = (userId: string, offer: string, status: string, ageSeconds = 0) =>
    db.query(
      `insert into public.checkout_sessions
        (user_id, offer, credits, status, stripe_session_id, created_at, expires_at)
      values ($1, $2, 30, $3, $4, now() - make_interval(secs => $5), now() + interval '1 day')`,
      [
        userId,
        offer,
        status,
        status === 'creating' ? null : `cs_test_${crypto.randomUUID().replaceAll('-', '')}`,
        ageSeconds,
      ],
    )

  const reserve = (owner: string, offer: string) =>
    actors.admin
      .rpc('reserve_checkout', { owner, offer, credits: 30 })
      .single<{ id: string; status: string }>()

  test('one subscription session in progress per user, across both plans', async () => {
    const user = await newUser()
    await insertSession(user.id, 'starter', 'open')

    await expect(insertSession(user.id, 'pro', 'creating')).rejects.toMatchObject({
      code: '23505',
    })
    await expect(insertSession(user.id, 'discovery', 'open')).resolves.toBeDefined()
  })

  test('reserve_checkout: the open session of the same plan is reused, the other plan is busy', async () => {
    const user = await newUser()
    await insertSession(user.id, 'starter', 'open')

    const same = await reserve(user.id, 'starter')
    expect(same.error).toBeNull()
    expect(same.data?.status).toBe('open')
    expect((await reserve(user.id, 'pro')).error?.message).toBe('checkout_busy')
  })

  test('reserve_checkout: a stale creating row of the other plan is expired', async () => {
    const user = await newUser()
    await insertSession(user.id, 'pro', 'creating', 120)

    const reserved = await reserve(user.id, 'starter')

    expect(reserved.error).toBeNull()
    expect(reserved.data?.status).toBe('creating')
    expect(await sessionsOf(user.id)).toEqual([
      { offer: 'pro', status: 'expired' },
      { offer: 'starter', status: 'creating' },
    ])
  })

  test('reserve_checkout: a non-ended subscription refuses the plans, not Discovery', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'unpaid' })
    await sync('customer.subscription.updated', id)

    expect((await reserve(user.id, 'starter')).error?.message).toBe('already_subscribed')
    expect((await reserve(user.id, 'pro')).error?.message).toBe('already_subscribed')
    expect((await reserve(user.id, 'discovery')).error).toBeNull()
  })

  test('reserve_checkout: an ended subscription refuses nothing', async () => {
    const { user, hold, sync } = await newSubscriber()
    const id = newSubscriptionId()
    hold(id, { status: 'incomplete_expired' })
    await sync('customer.subscription.updated', id)

    expect((await reserve(user.id, 'starter')).error).toBeNull()
  })

  test('newer_duplicate_subscription is closed to the clients', async () => {
    const { apiUrl, publishableKey } = inject('stack')
    const user = await newUser()
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${user.token}` } },
    })

    const { error } = await client.rpc('newer_duplicate_subscription', { owner: user.id })

    expect(error).not.toBeNull()
  })
})
