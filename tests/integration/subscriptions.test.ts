import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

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
  linkCustomer,
  monthFrom,
  newCustomerId,
  newSubscriptionId,
  nowSeconds,
  type Plan,
  RECEIVED,
  simulatedPlans,
  subscription,
} from './support/stripe-billing'
import { newTestEmail } from './support/sweep'

interface SubscriptionRow {
  user_id: string
  stripe_subscription_id: string
  plan: string
  status: string
  current_period_end: Date
  cancel_at_period_end: boolean
}

/** What a client may read: never the Stripe subscription id. */
const CLIENT_COLUMNS = 'user_id, plan, status, current_period_end, cancel_at_period_end, created_at'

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

async function rowsOf(userId: string): Promise<SubscriptionRow[]> {
  const { rows } = await db.query<SubscriptionRow>(
    `select user_id, stripe_subscription_id, plan, status, current_period_end, cancel_at_period_end
    from public.subscriptions where user_id = $1 order by created_at`,
    [userId],
  )
  return rows
}

async function rowOf(id: string): Promise<SubscriptionRow | undefined> {
  const { rows } = await db.query<SubscriptionRow>(
    `select user_id, stripe_subscription_id, plan, status, current_period_end, cancel_at_period_end
    from public.subscriptions where stripe_subscription_id = $1`,
    [id],
  )
  return rows[0]
}

const at = (seconds: number) => new Date(seconds * 1000)

/** A user with a customer, a subscription of theirs that Stripe holds, and the fake port. */
async function newSubscriber(plan: Plan = 'starter') {
  const user = await newUser()
  const customer = await linkCustomer(db, user)
  const id = newSubscriptionId()
  const period = monthFrom(nowSeconds())
  const fake = fakePayments(plans)
  const state = (changes: Partial<Parameters<typeof subscription>[0]> = {}) =>
    subscription({ id, customer, plan, status: 'active', period, ...changes })
  fake.stripe.set(id, state())
  return { user, customer, id, period, state, ...fake, billing: { payments: fake.payments, store } }
}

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

describe('customer.subscription events', () => {
  test('created: the row holds the state that Stripe gives now', async () => {
    const { user, id, period, state, reads, billing } = await newSubscriber()

    expect(await deliver(eventBody('customer.subscription.created', state()), billing)).toEqual(
      RECEIVED,
    )

    expect(reads).toEqual([id])
    expect(await rowsOf(user)).toEqual([
      {
        user_id: user,
        stripe_subscription_id: id,
        plan: 'starter',
        status: 'active',
        current_period_end: at(period.end),
        cancel_at_period_end: false,
      },
    ])
  })

  test('the plan is the lookup_key of the price: pro', async () => {
    const { user, state, billing } = await newSubscriber('pro')

    await deliver(eventBody('customer.subscription.created', state()), billing)

    expect((await rowsOf(user)).map(({ plan }) => plan)).toEqual(['pro'])
  })

  test('the state comes from Stripe, not from the event', async () => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.set(id, state({ status: 'past_due' }))

    await deliver(eventBody('customer.subscription.updated', state({ status: 'active' })), billing)

    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['past_due'])
  })

  test('updated: cancel_at_period_end, or a cancel_at, marks the end of the period', async () => {
    const { user, state, stripe, id, period, billing } = await newSubscriber()
    await deliver(eventBody('customer.subscription.created', state()), billing)

    stripe.set(id, state({ cancelAtPeriodEnd: true }))
    await deliver(eventBody('customer.subscription.updated', state()), billing)
    expect((await rowsOf(user)).map((row) => row.cancel_at_period_end)).toEqual([true])

    stripe.set(id, state())
    await deliver(eventBody('customer.subscription.updated', state()), billing)
    expect((await rowsOf(user)).map((row) => row.cancel_at_period_end)).toEqual([false])

    stripe.set(id, state({ cancelAt: period.end }))
    await deliver(eventBody('customer.subscription.updated', state()), billing)
    expect((await rowsOf(user)).map((row) => row.cancel_at_period_end)).toEqual([true])
  })

  test('a renewal moves the end of the period', async () => {
    const { user, state, stripe, id, period, billing } = await newSubscriber()
    await deliver(eventBody('customer.subscription.created', state()), billing)
    const next = monthFrom(period.end)

    stripe.set(id, state({ period: next }))
    await deliver(eventBody('customer.subscription.updated', state()), billing)

    expect((await rowsOf(user)).map((row) => row.current_period_end)).toEqual([at(next.end)])
  })

  test('deleted: the row becomes canceled', async () => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    await deliver(eventBody('customer.subscription.created', state()), billing)

    stripe.set(id, state({ status: 'canceled' }))
    expect(
      await deliver(
        eventBody('customer.subscription.deleted', state({ status: 'canceled' })),
        billing,
      ),
    ).toEqual(RECEIVED)

    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['canceled'])
  })

  test('the same event twice: one row', async () => {
    const { user, state, billing } = await newSubscriber()
    const body = eventBody('customer.subscription.created', state())

    expect(await deliver(body, billing)).toEqual(RECEIVED)
    expect(await deliver(body, billing)).toEqual(RECEIVED)
    await Promise.all([deliver(body, billing), deliver(body, billing)])

    expect(await rowsOf(user)).toHaveLength(1)
  })
})

describe('events out of order', () => {
  test('an older read that arrives after a newer one does not overwrite it', async () => {
    const { user, state, stripe, id, delayReads, billing } = await newSubscriber()
    await deliver(eventBody('customer.subscription.created', state()), billing)

    // The first delivery reads `past_due`, then waits; the second reads `active` and writes first.
    stripe.set(id, state({ status: 'past_due' }))
    delayReads(500, 0)
    const older = deliver(eventBody('customer.subscription.updated', state()), billing)
    await new Promise((resolve) => setTimeout(resolve, 50))
    stripe.set(id, state({ status: 'active', cancelAtPeriodEnd: true }))
    const newer = deliver(eventBody('customer.subscription.updated', state()), billing)

    expect(await Promise.all([older, newer])).toEqual([RECEIVED, RECEIVED])
    expect(await rowsOf(user)).toMatchObject([{ status: 'active', cancel_at_period_end: true }])
  })

  test('a canceled row stays canceled when a stale updated (active) arrives', async () => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.set(id, state({ status: 'canceled' }))
    await deliver(eventBody('customer.subscription.deleted', state()), billing)

    stripe.set(id, state({ status: 'active' }))
    expect(await deliver(eventBody('customer.subscription.updated', state()), billing)).toEqual(
      RECEIVED,
    )

    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['canceled'])
  })

  test('an incomplete_expired row never becomes non-ended again', async () => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.set(id, state({ status: 'incomplete_expired' }))
    await deliver(eventBody('customer.subscription.updated', state()), billing)

    stripe.set(id, state({ status: 'incomplete' }))
    await deliver(eventBody('customer.subscription.updated', state()), billing)

    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['incomplete_expired'])
  })
})

describe('subscription events that change nothing', () => {
  test('an unknown customer: 200 ignored, and no row', async () => {
    const user = await newUser()
    const id = newSubscriptionId()
    const fake = fakePayments(plans)
    const state = subscription({
      id,
      customer: newCustomerId(),
      plan: 'starter',
      status: 'active',
      period: monthFrom(nowSeconds()),
      metadata: { user_id: user },
    })
    fake.stripe.set(id, state)

    const body = eventBody('customer.subscription.created', state)
    expect(await deliver(body, { payments: fake.payments, store })).toEqual(IGNORED)

    expect(fake.reads).toEqual([])
    expect(await rowOf(id)).toBeUndefined()
  })

  test('a forged metadata.user_id: the row belongs to the user of the customer', async () => {
    const other = await newUser()
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.set(id, state({ metadata: { user_id: other } }))

    await deliver(
      eventBody('customer.subscription.created', state({ metadata: { user_id: other } })),
      billing,
    )

    expect(await rowsOf(other)).toEqual([])
    expect(await rowsOf(user)).toHaveLength(1)
  })

  test.each([
    ['an unknown lookup_key', { plan: 'enterprise' }],
    ['two items', { items: 2 }],
    ['no item', { items: 0 }],
  ])('%s: 500 unknown_price, and no row', async (_, change) => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.set(id, state(change))

    expect(await deliver(eventBody('customer.subscription.created', state()), billing)).toEqual({
      status: 500,
      body: { error: 'unknown_price' },
    })
    expect(await rowsOf(user)).toEqual([])
  })

  test('a wrong api_version: 500, and Stripe is not read', async () => {
    const { user, state, reads, billing } = await newSubscriber()

    const body = eventBody('customer.subscription.created', state(), { apiVersion: '2024-06-20' })
    expect(await deliver(body, billing)).toEqual({
      status: 500,
      body: { error: 'api_version_mismatch' },
    })
    expect(reads).toEqual([])
    expect(await rowsOf(user)).toEqual([])
  })

  test('a failed read of Stripe: 500, so Stripe retries', async () => {
    const { user, state, stripe, id, billing } = await newSubscriber()
    stripe.delete(id)

    expect(await deliver(eventBody('customer.subscription.created', state()), billing)).toEqual({
      status: 500,
      body: { error: 'unexpected' },
    })
    expect(await rowsOf(user)).toEqual([])
  })
})

describe('sync_subscription', () => {
  const call = (args: Record<string, unknown>) => actors.admin.rpc('sync_subscription', args)

  function argsFor(owner: string, subscriptionId: string, overrides: Record<string, unknown> = {}) {
    return {
      owner,
      subscription: subscriptionId,
      plan: 'starter',
      status: 'active',
      period_end: new Date(Date.now() + 86_400_000).toISOString(),
      cancel_at_period_end: false,
      synced_at: new Date().toISOString(),
      ...overrides,
    }
  }

  test('updates only with a later synced_at', async () => {
    const user = await newUser()
    const id = newSubscriptionId()
    const late = new Date(Date.now() + 1000).toISOString()

    expect(
      (await call(argsFor(user, id, { synced_at: late, status: 'past_due' }))).error,
    ).toBeNull()
    expect((await call(argsFor(user, id, { status: 'active' }))).error).toBeNull()
    expect((await call(argsFor(user, id, { synced_at: late, status: 'active' }))).error).toBeNull()

    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['past_due'])
  })

  test('a subscription of another owner: invalid_argument, and the row is unchanged', async () => {
    const user = await newUser()
    const other = await newUser()
    const id = newSubscriptionId()
    await call(argsFor(user, id))

    const { error } = await call(
      argsFor(other, id, {
        synced_at: new Date(Date.now() + 1000).toISOString(),
        status: 'paused',
      }),
    )

    expect(error?.message).toBe('invalid_argument')
    expect(await rowsOf(other)).toEqual([])
    expect((await rowsOf(user)).map(({ status }) => status)).toEqual(['active'])
  })

  test('refuses an unknown plan or status', async () => {
    const user = await newUser()

    const plan = await call(argsFor(user, newSubscriptionId(), { plan: 'enterprise' }))
    const status = await call(argsFor(user, newSubscriptionId(), { status: 'deleted' }))

    expect(plan.error).not.toBeNull()
    expect(status.error).not.toBeNull()
    expect(await rowsOf(user)).toEqual([])
  })
})

describe('access of the client', () => {
  let rowOfA: string
  let rowOfB: string

  beforeAll(async () => {
    rowOfA = newSubscriptionId()
    rowOfB = newSubscriptionId()
    const end = new Date(Date.now() + 86_400_000).toISOString()
    for (const [owner, id] of [
      [actors.userA.id, rowOfA],
      [actors.userB.id, rowOfB],
    ] as const) {
      const { error } = await actors.admin.rpc('sync_subscription', {
        owner,
        subscription: id,
        plan: 'starter',
        status: 'active',
        period_end: end,
        cancel_at_period_end: false,
        synced_at: new Date().toISOString(),
      })
      if (error) throw error
    }
  })

  test('each user reads exactly their own row', async () => {
    for (const actor of ['userA', 'userB'] as const) {
      const { data, error } = await actors[actor].client
        .from('subscriptions')
        .select(CLIENT_COLUMNS)

      expect(error).toBeNull()
      expect(data).toEqual([
        expect.objectContaining({ user_id: actors[actor].id, plan: 'starter', status: 'active' }),
      ])
    }
  })

  test('the Stripe subscription id and the sync columns are not readable', async () => {
    for (const columns of ['stripe_subscription_id', 'synced_at', 'id', '*']) {
      const { error } = await actors.userA.client.from('subscriptions').select(columns)
      expect(error?.code).toBe('42501')
    }
  })

  test('the visitor is denied', async () => {
    const { error } = await actors.anonymous.from('subscriptions').select(CLIENT_COLUMNS)

    expect(error?.code).toBe('42501')
  })

  test('A cannot insert, update or delete a row, theirs or of B', async () => {
    const before = [await rowOf(rowOfA), await rowOf(rowOfB)]
    const table = () => actors.userA.client.from('subscriptions')

    const answers = [
      await table().insert({
        user_id: actors.userA.id,
        stripe_subscription_id: newSubscriptionId(),
        plan: 'pro',
        status: 'active',
        current_period_end: new Date().toISOString(),
        synced_at: new Date().toISOString(),
      }),
      await table().update({ plan: 'pro' }).eq('user_id', actors.userA.id),
      await table().update({ plan: 'pro' }).eq('user_id', actors.userB.id),
      await table().delete().eq('user_id', actors.userA.id),
      await table().delete().eq('user_id', actors.userB.id),
    ]

    expect(answers.map(({ error }) => error?.code)).toEqual([
      '42501',
      '42501',
      '42501',
      '42501',
      '42501',
    ])
    expect([await rowOf(rowOfA), await rowOf(rowOfB)]).toEqual(before)
  })

  test('only the service role may execute the functions', async () => {
    const { rows } = await db.query(
      `select role,
        has_function_privilege(role,
          'public.sync_subscription(uuid, text, text, text, timestamptz, boolean, timestamptz)',
          'execute') as sync,
        has_function_privilege(role, 'public.grant_invoice(uuid, text, integer, timestamptz)',
          'execute') as grant
      from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    )
    const sync = await actors.userA.client.rpc('sync_subscription', {
      owner: actors.userA.id,
      subscription: newSubscriptionId(),
      plan: 'pro',
      status: 'active',
      period_end: new Date().toISOString(),
      cancel_at_period_end: false,
      synced_at: new Date().toISOString(),
    })
    const grant = await actors.userA.client.rpc('grant_invoice', {
      owner: actors.userA.id,
      invoice: 'in_test_forged',
      credits: 10,
      expires: new Date(Date.now() + 86_400_000).toISOString(),
    })

    expect(rows).toEqual([
      { role: 'anon', sync: false, grant: false },
      { role: 'authenticated', sync: false, grant: false },
      { role: 'service_role', sync: true, grant: true },
    ])
    expect([sync.error?.code, grant.error?.code]).toEqual(['42501', '42501'])
  })

  test('the row goes with the account', async () => {
    const user = await newUser()
    const id = newSubscriptionId()
    const { error } = await actors.admin.rpc('sync_subscription', {
      owner: user,
      subscription: id,
      plan: 'pro',
      status: 'active',
      period_end: new Date().toISOString(),
      cancel_at_period_end: false,
      synced_at: new Date().toISOString(),
    })
    expect(error).toBeNull()

    const deleted = await actors.admin.auth.admin.deleteUser(user)
    expect(deleted.error).toBeNull()
    extraUsers.splice(extraUsers.indexOf(user), 1)

    expect(await rowOf(id)).toBeUndefined()
  })
})
