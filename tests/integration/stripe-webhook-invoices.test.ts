import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import type { PlanPrice } from '../../supabase/functions/_shared/payments.ts'
import type { BillingStore } from '../../supabase/functions/stripe-webhook/webhook.ts'
import { createTestActors, type TestActors } from './support/actors'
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
  newCustomerId,
  newInvoiceId,
  newSubscriptionId,
  nowSeconds,
  type Plan,
  RECEIVED,
  sign,
  simulatedPlans,
  subscription,
} from './support/stripe-billing'
import { newTestEmail } from './support/sweep'

interface LedgerRow {
  user_id: string | null
  amount: number
  source: string
  reason: string
  expires_at: Date | null
  reference: string
}

let db: Client
let actors: TestActors
let plans: Record<Plan, PlanPrice>
let store: BillingStore
const extraUsers: string[] = []

async function newUser(): Promise<string> {
  const created = await actors.admin.auth.admin.createUser({
    email: newTestEmail(),
    password: crypto.randomUUID(),
    email_confirm: true,
  })
  if (created.error) throw created.error
  extraUsers.push(created.data.user.id)
  return created.data.user.id
}

/** A user whose garage has a Stripe customer, and a new subscription of theirs. */
async function newSubscriber() {
  const user = await newUser()
  const customer = await linkCustomer(db, user)
  return { user, customer, subscription: newSubscriptionId() }
}

function billing() {
  return { payments: fakePayments(plans).payments, store }
}

async function grantsOf(userId: string): Promise<LedgerRow[]> {
  const { rows } = await db.query<LedgerRow>(
    `select user_id, amount, source, reason, expires_at, reference from public.credit_ledger
    where user_id = $1 and source = 'subscription' order by expires_at, reference`,
    [userId],
  )
  return rows
}

async function entriesWithReference(reference: string): Promise<LedgerRow[]> {
  const { rows } = await db.query<LedgerRow>(
    `select user_id, amount, source, reason, expires_at, reference from public.credit_ledger
    where reference = $1`,
    [reference],
  )
  return rows
}

async function subscriptionBalanceOf(userId: string): Promise<number> {
  const { rows } = await db.query<{ subscription: number }>(
    'select subscription from public.credit_balances where user_id = $1',
    [userId],
  )
  return rows[0]?.subscription ?? 0
}

async function subscriptionRowsOf(userId: string) {
  const { rows } = await db.query<{ stripe_subscription_id: string; status: string }>(
    'select stripe_subscription_id, status from public.subscriptions where user_id = $1',
    [userId],
  )
  return rows
}

const at = (seconds: number) => new Date(seconds * 1000)

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  plans = await simulatedPlans()
  store = billingStore(actors.admin)
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('the grant of a paid invoice', () => {
  test('the first payment: one entry, with the credits of the Price, until the end of the line period', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const period = monthFrom(nowSeconds())
    const paid = invoice({ customer, subscription: sub, price: plans.starter, period })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(RECEIVED)

    expect(await grantsOf(user)).toEqual([
      {
        user_id: user,
        amount: plans.starter.credits,
        source: 'subscription',
        reason: 'grant',
        expires_at: at(period.end),
        reference: `invoice:${paid.id}`,
      },
    ])
    expect(await subscriptionBalanceOf(user)).toBe(plans.starter.credits)
  })

  test('the Pro plan grants the credits of its own Price', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.pro,
      period: monthFrom(nowSeconds()),
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(RECEIVED)

    expect((await grantsOf(user)).map(({ amount }) => amount)).toEqual([plans.pro.credits])
  })

  test('a renewal adds a second entry, and the first keeps its own expiry: no rollover', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const first = monthFrom(nowSeconds() - 10 * 24 * 60 * 60)
    const second = monthFrom(first.end)
    const created = invoice({ customer, subscription: sub, price: plans.starter, period: first })
    const renewal = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: second,
      billingReason: 'subscription_cycle',
    })

    expect(await deliver(eventBody('invoice.paid', created), billing())).toEqual(RECEIVED)
    expect(await deliver(eventBody('invoice.paid', renewal), billing())).toEqual(RECEIVED)

    expect(
      (await grantsOf(user)).map(({ reference, expires_at }) => [reference, expires_at]),
    ).toEqual([
      [`invoice:${created.id}`, at(first.end)],
      [`invoice:${renewal.id}`, at(second.end)],
    ])
  })

  test('the expiry is the line period, never the event date', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const period = monthFrom(nowSeconds())
    const paid = invoice({ customer, subscription: sub, price: plans.starter, period })

    const body = eventBody('invoice.paid', paid, { created: period.start + 12345 })
    expect(await deliver(body, billing())).toEqual(RECEIVED)

    expect((await grantsOf(user)).map(({ expires_at }) => expires_at)).toEqual([at(period.end)])
  })
})

describe('duplicates', () => {
  test('the same event twice, in sequence: one entry', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
    })
    const body = eventBody('invoice.paid', paid)

    expect(await deliver(body, billing())).toEqual(RECEIVED)
    expect(await deliver(body, billing())).toEqual(RECEIVED)

    expect(await grantsOf(user)).toHaveLength(1)
    expect(await subscriptionBalanceOf(user)).toBe(plans.starter.credits)
  })

  test('the same invoice in two events, in parallel: one entry', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
    })
    const body = eventBody('invoice.paid', paid)

    const results = await Promise.all([
      deliver(body, billing()),
      deliver(body, billing()),
      deliver(eventBody('invoice.paid', paid), billing()),
      deliver(eventBody('invoice.paid', paid), billing()),
    ])

    expect(results).toEqual([RECEIVED, RECEIVED, RECEIVED, RECEIVED])
    expect(await grantsOf(user)).toHaveLength(1)
    expect(await subscriptionBalanceOf(user)).toBe(plans.starter.credits)
  })
})

describe('events out of order', () => {
  test('an invoice before any subscription event is granted; the subscription comes later', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const period = monthFrom(nowSeconds())
    const { payments, stripe } = fakePayments(plans)
    const current = subscription({ id: sub, customer, plan: 'starter', status: 'active', period })
    stripe.set(sub, current)
    const paid = invoice({ customer, subscription: sub, price: plans.starter, period })

    expect(await deliver(eventBody('invoice.paid', paid), { payments, store })).toEqual(RECEIVED)
    expect(await subscriptionBalanceOf(user)).toBe(plans.starter.credits)
    expect(await subscriptionRowsOf(user)).toEqual([])

    const created = eventBody('customer.subscription.created', current)
    expect(await deliver(created, { payments, store })).toEqual(RECEIVED)
    expect(await subscriptionRowsOf(user)).toEqual([
      { stripe_subscription_id: sub, status: 'active' },
    ])
  })

  test('a late retry of an invoice whose period is over: written, and it counts 0', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const period = monthFrom(nowSeconds() - 40 * 24 * 60 * 60)
    const paid = invoice({ customer, subscription: sub, price: plans.starter, period })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(RECEIVED)

    expect((await grantsOf(user)).map(({ expires_at }) => expires_at)).toEqual([at(period.end)])
    expect(await subscriptionBalanceOf(user)).toBe(0)
  })
})

describe('invoices that grant nothing', () => {
  test.each(['subscription_update', 'manual', 'subscription_threshold'])(
    'billing_reason %s: 200 ignored, nothing granted',
    async (billingReason) => {
      const { user, customer, subscription: sub } = await newSubscriber()
      const paid = invoice({
        customer,
        subscription: sub,
        price: plans.starter,
        period: monthFrom(nowSeconds()),
        billingReason,
      })

      expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(IGNORED)
      expect(await grantsOf(user)).toEqual([])
    },
  )

  test('an invoice that is not paid: 200 ignored', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const open = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      status: 'open',
    })

    expect(await deliver(eventBody('invoice.paid', open), billing())).toEqual(IGNORED)
    expect(await grantsOf(user)).toEqual([])
  })

  test('an unknown customer: 200 ignored, and nothing is written', async () => {
    const user = await newUser()
    const paid = invoice({
      customer: newCustomerId(),
      subscription: newSubscriptionId(),
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      metadata: { user_id: user },
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(IGNORED)
    expect(await entriesWithReference(`invoice:${paid.id}`)).toEqual([])
    expect(await grantsOf(user)).toEqual([])
  })

  test('a forged metadata.user_id: the customer decides, the other user gets nothing', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const other = await newUser()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      metadata: { user_id: other },
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(RECEIVED)

    expect(await grantsOf(other)).toEqual([])
    expect(await grantsOf(user)).toHaveLength(1)
  })

  test('an unknown price: 500 unknown_price, so Stripe retries, and nothing is written', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      linePrice: 'price_test_unknown',
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual({
      status: 500,
      body: { error: 'unknown_price' },
    })
    expect(await grantsOf(user)).toEqual([])
  })

  test('more than one line: 500 unknown_price', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      extraLines: 1,
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual({
      status: 500,
      body: { error: 'unknown_price' },
    })
    expect(await grantsOf(user)).toEqual([])
  })

  test.each([
    ['another', '2020-08-27'],
    ['no', null],
  ])('%s api_version: 500 api_version_mismatch, and nothing is written', async (_, apiVersion) => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
    })

    expect(await deliver(eventBody('invoice.paid', paid, { apiVersion }), billing())).toEqual({
      status: 500,
      body: { error: 'api_version_mismatch' },
    })
    expect(await grantsOf(user)).toEqual([])
  })

  test.each([
    ['a quantity of 2', { quantity: 2 }],
    ['a wrong amount', { amountPaid: 1 }],
    ['another currency', { currency: 'usd' }],
  ])('%s: 200 ignored, and nothing is written', async (_, change) => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
      ...change,
    })

    expect(await deliver(eventBody('invoice.paid', paid), billing())).toEqual(IGNORED)
    expect(await grantsOf(user)).toEqual([])
  })

  test('without payments configured: 503, so Stripe retries', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const paid = invoice({
      customer,
      subscription: sub,
      price: plans.starter,
      period: monthFrom(nowSeconds()),
    })

    expect(await deliver(eventBody('invoice.paid', paid), { payments: null, store })).toEqual({
      status: 503,
      body: { error: 'payments_unavailable' },
    })
    expect(await grantsOf(user)).toEqual([])
  })

  test('the logs hold the code and the status only', async () => {
    const { user, customer, subscription: sub } = await newSubscriber()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const period = monthFrom(nowSeconds())
    try {
      const unknown = invoice({
        customer: newCustomerId(),
        subscription: sub,
        price: plans.starter,
        period,
      })
      const mismatch = invoice({
        customer,
        subscription: sub,
        price: plans.starter,
        period,
        quantity: 2,
      })
      const badPrice = invoice({
        customer,
        subscription: sub,
        price: plans.starter,
        period,
        linePrice: 'price_test_unknown',
      })
      await deliver(eventBody('invoice.paid', unknown), billing())
      await deliver(eventBody('invoice.paid', mismatch), billing())
      await deliver(eventBody('invoice.paid', badPrice), billing())
      await deliver(eventBody('invoice.paid', mismatch, { apiVersion: '2020-08-27' }), billing())
      const failing = { ...store, grantInvoice: () => Promise.reject(new Error(`failed ${user}`)) }
      const paid = invoice({ customer, subscription: sub, price: plans.starter, period })
      await deliver(eventBody('invoice.paid', paid), {
        payments: billing().payments,
        store: failing,
      })

      const lines = logged.mock.calls.map((args) => args.join(' '))
      expect(lines.map((line) => (JSON.parse(line) as { error: string }).error)).toEqual([
        'unknown_customer',
        'invoice_mismatch',
        'unknown_price',
        'api_version_mismatch',
        'unexpected',
      ])
      for (const line of lines) {
        expect(Object.keys(JSON.parse(line) as object).sort()).toEqual(['error', 'status'])
        for (const secret of [user, customer, sub, paid.id, 'buyer@example.test']) {
          expect(line).not.toContain(secret)
        }
      }
    } finally {
      logged.mockRestore()
    }
  })
})

describe('grant_invoice', () => {
  test('returns the entry, and the existing one on a second call', async () => {
    const user = await newUser()
    const id = newInvoiceId()
    const expires = new Date(Date.now() + 60_000).toISOString()

    const first = await actors.admin.rpc('grant_invoice', {
      owner: user,
      invoice: id,
      credits: 3,
      expires,
    })
    const second = await actors.admin.rpc('grant_invoice', {
      owner: user,
      invoice: id,
      credits: 5,
      expires,
    })

    expect(first.error).toBeNull()
    expect(first.data).toMatchObject({ user_id: user, amount: 3, reference: `invoice:${id}` })
    expect(second.data).toEqual(first.data)
    expect(await entriesWithReference(`invoice:${id}`)).toHaveLength(1)
  })

  test('an entry of another user, credits out of 1 to 1000, or no expiry: invalid_argument', async () => {
    const user = await newUser()
    const other = await newUser()
    const id = newInvoiceId()
    const expires = new Date(Date.now() + 60_000).toISOString()
    const granted = await actors.admin.rpc('grant_invoice', {
      owner: user,
      invoice: id,
      credits: 3,
      expires,
    })
    expect(granted.error).toBeNull()

    const calls = [
      { owner: other, invoice: id, credits: 3, expires },
      { owner: user, invoice: newInvoiceId(), credits: 0, expires },
      { owner: user, invoice: newInvoiceId(), credits: 1001, expires },
      { owner: user, invoice: newInvoiceId(), credits: 3, expires: null },
    ]
    for (const args of calls) {
      const { error } = await actors.admin.rpc('grant_invoice', args)
      expect(error?.message).toBe('invalid_argument')
    }
    expect(await grantsOf(other)).toEqual([])
    expect(await grantsOf(user)).toHaveLength(1)
  })
})

describe('the local function', () => {
  test('a signed invoice.paid, in the shape of the acceptance test, grants with the simulated provider', async () => {
    const { apiUrl } = inject('stack')
    const { user, customer, subscription: sub } = await newSubscriber()
    const period = monthFrom(nowSeconds())
    const paid = invoice({ customer, subscription: sub, price: plans.starter, period })
    const body = eventBody('invoice.paid', paid)

    const response = await fetch(`${apiUrl}/functions/v1/stripe-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(body) },
      body,
    })

    expect({ status: response.status, body: await response.json() }).toEqual(RECEIVED)
    expect(await subscriptionBalanceOf(user)).toBe(plans.starter.credits)
  })
})
