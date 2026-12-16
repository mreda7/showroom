import { createHmac } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'

import {
  chooseSubscriptionPayments,
  type PlanPrice,
  type SubscriptionPayments,
} from '../../../supabase/functions/_shared/payments.ts'
import { STRIPE_VERSION } from '../../../supabase/functions/_shared/stripe.ts'
import {
  type BillingStore,
  handleWebhook,
  type Store,
  WrongOwner,
} from '../../../supabase/functions/stripe-webhook/webhook.ts'

/** The value of `STRIPE_WEBHOOK_SECRET` in `supabase/config.jsonc`: local only, public. */
export const SECRET = 'local-only-stripe-webhook' // gitleaks:allow
const ENV: Record<string, string> = { STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_MODE: 'test' }
export const get = (name: string) => ENV[name]

export const RECEIVED = { status: 200, body: { received: true } }
export const IGNORED = { status: 200, body: { ignored: true } }

export type Plan = 'starter' | 'pro'

const DAY_SECONDS = 24 * 60 * 60
export const nowSeconds = () => Math.floor(Date.now() / 1000)
const hex = () => crypto.randomUUID().replaceAll('-', '')

export interface Period {
  start: number
  end: number
}

/** A month from `start`, in unix seconds. */
export const monthFrom = (start: number): Period => ({ start, end: start + 30 * DAY_SECONDS })

/** The catalogue of the simulated provider: fictitious credits and amounts. */
export async function simulatedPlans(): Promise<Record<Plan, PlanPrice>> {
  const payments = chooseSubscriptionPayments((name) =>
    name === 'PAYMENT_PROVIDER' ? 'simulated' : undefined,
  )
  if (!payments) throw new Error('No simulated payments')
  const plans = await payments.plans()
  const plan = (id: Plan) => {
    const found = plans.find((candidate) => candidate.plan === id)
    if (!found) throw new Error(`No plan ${id}`)
    return found
  }
  return { starter: plan('starter'), pro: plan('pro') }
}

/**
 * A payments port whose subscriptions are what Stripe holds now (`stripe`), whatever the event says,
 * as `GET /v1/subscriptions/{id}` answers. `delay` slows down one read, to order two deliveries. A
 * cancellation (`DELETE /v1/subscriptions/{id}`) is recorded in `cancels`, and makes it `canceled`.
 */
export function fakePayments(plans: Record<Plan, PlanPrice>) {
  const stripe = new Map<string, object>()
  const reads: string[] = []
  const cancels: string[] = []
  let delays: number[] = []
  let cancelFails = false
  const payments: SubscriptionPayments = {
    async plans() {
      return [plans.starter, plans.pro]
    },
    async currentSubscription(id) {
      reads.push(id)
      const current = stripe.get(id)
      const delay = delays.shift() ?? 0
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      if (!current) throw new Error('stripe_status_404')
      return structuredClone(current)
    },
    async cancelSubscription(id) {
      cancels.push(id)
      if (cancelFails) throw new Error('stripe_status_500')
      const current = stripe.get(id)
      if (!current) throw new Error('stripe_status_404')
      const canceled = { ...current, status: 'canceled', cancel_at_period_end: false }
      stripe.set(id, canceled)
      return structuredClone(canceled)
    },
  }
  return {
    payments,
    stripe,
    reads,
    cancels,
    /** Whether the next cancellations fail at the port. */
    failCancels: (value: boolean) => {
      cancelFails = value
    },
    /** The next reads wait these milliseconds, in order. */
    delayReads: (...values: number[]) => {
      delays = values
    },
  }
}

/** The store of `index.ts`, on the real database, through the service role. */
export function billingStore(admin: SupabaseClient): BillingStore {
  return {
    async userOfCustomer(customer) {
      const { data, error } = await admin
        .from('garage_profiles')
        .select('user_id')
        .eq('stripe_customer_id', customer)
        .maybeSingle<{ user_id: string }>()
      if (error) throw error
      return data?.user_id ?? null
    },
    async syncSubscription(sync) {
      const { error } = await admin.rpc('sync_subscription', {
        owner: sync.owner,
        subscription: sync.subscription,
        plan: sync.plan,
        status: sync.status,
        period_end: sync.periodEnd.toISOString(),
        cancel_at_period_end: sync.cancelAtPeriodEnd,
        synced_at: sync.syncedAt.toISOString(),
      })
      if (error?.message === 'invalid_argument') throw new WrongOwner()
      if (error) throw error
    },
    async grantInvoice(grant) {
      const { error } = await admin.rpc('grant_invoice', {
        owner: grant.owner,
        invoice: grant.invoice,
        credits: grant.credits,
        expires: grant.expires.toISOString(),
      })
      if (error?.message === 'invalid_argument') throw new WrongOwner()
      if (error) throw error
    },
    async newerDuplicate(owner) {
      const { data, error } = await admin.rpc('newer_duplicate_subscription', { owner })
      if (error) throw error
      return (data as string | null) ?? null
    },
  }
}

/** The Checkout store is not used by these events: any call fails the test. */
export const checkoutStore: Store = {
  ownerOf: () => Promise.reject(new Error('checkout store used')),
  offerOf: () => Promise.reject(new Error('checkout store used')),
  grant: () => Promise.reject(new Error('checkout store used')),
  close: () => Promise.reject(new Error('checkout store used')),
}

export interface EventOptions {
  id?: string
  apiVersion?: string | null
  livemode?: boolean
  created?: number
}

/** A Stripe event about `object`, in the shape of the pinned API version. */
export function eventBody(
  type: string,
  object: object,
  {
    id = `evt_${hex()}`,
    apiVersion = STRIPE_VERSION,
    livemode = false,
    created = nowSeconds(),
  }: EventOptions = {},
): string {
  return JSON.stringify({
    id,
    object: 'event',
    api_version: apiVersion,
    created,
    type,
    livemode,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: { object },
  })
}

/** The header of Stripe: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. */
export function sign(body: string): string {
  const timestamp = nowSeconds()
  const signature = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${signature}`
}

export function signedRequest(body: string): Request {
  return new Request('https://functions.example.test/stripe-webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(body) },
    body,
  })
}

export async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as unknown }
}

/** Delivers a signed event to the pure handler. */
export async function deliver(
  body: string,
  billing: { payments: SubscriptionPayments | null; store: BillingStore } | undefined,
) {
  return answer(await handleWebhook(signedRequest(body), checkoutStore, get, Date.now(), billing))
}

export const newCustomerId = () => `cus_test_${hex()}`
export const newSubscriptionId = () => `sub_test_${hex()}`
export const newInvoiceId = () => `in_test_${hex()}`

/** Links a Stripe customer to the user, as the function `checkout` does. */
export async function linkCustomer(db: Client, userId: string): Promise<string> {
  const customer = newCustomerId()
  const { rowCount } = await db.query(
    'update public.garage_profiles set stripe_customer_id = $2 where user_id = $1',
    [userId, customer],
  )
  if (rowCount !== 1) throw new Error('The user has no garage profile')
  return customer
}

export interface InvoiceInput {
  customer: string
  subscription: string
  price: PlanPrice
  period: Period
  id?: string
  billingReason?: string
  status?: string
  quantity?: number
  amountPaid?: number
  currency?: string
  /** The Stripe Price of the line: the catalogue Price of `price` by default. */
  linePrice?: string
  /** More lines, after the first one. */
  extraLines?: number
  metadata?: Record<string, string>
}

/** A paid invoice of a subscription: https://docs.stripe.com/api/invoices/object (basil and later). */
export function invoice(input: InvoiceInput) {
  const {
    customer,
    subscription,
    price,
    period,
    id = newInvoiceId(),
    billingReason = 'subscription_create',
    status = 'paid',
    quantity = 1,
    amountPaid = price.amountPaid,
    currency = price.currency,
    linePrice = price.price,
    extraLines = 0,
    metadata = {},
  } = input
  const line = (linePriceId: string) => ({
    id: `il_test_${hex()}`,
    object: 'line_item',
    amount: amountPaid,
    currency,
    quantity,
    period,
    metadata: {},
    pricing: {
      type: 'price_details',
      price_details: { price: linePriceId, product: `prod_test_${price.plan}` },
      unit_amount_decimal: String(amountPaid),
    },
    parent: {
      type: 'subscription_item_details',
      invoice_item_details: null,
      subscription_item_details: {
        subscription,
        subscription_item: `si_test_${subscription}`,
        invoice_item: null,
        proration: false,
      },
    },
  })
  return {
    id,
    object: 'invoice',
    livemode: false,
    customer,
    customer_email: 'buyer@example.test',
    status,
    billing_reason: billingReason,
    currency,
    created: period.start,
    amount_due: amountPaid,
    amount_paid: amountPaid,
    amount_remaining: 0,
    hosted_invoice_url: 'https://invoice.example.test/i',
    invoice_pdf: 'https://invoice.example.test/i.pdf',
    metadata,
    parent: {
      type: 'subscription_details',
      quote_details: null,
      subscription_details: { subscription, metadata },
    },
    lines: {
      object: 'list',
      has_more: false,
      data: [line(linePrice), ...Array.from({ length: extraLines }, () => line(price.price))],
    },
  }
}

export interface SubscriptionInput {
  id: string
  customer: string
  plan: string
  status: string
  period: Period
  cancelAtPeriodEnd?: boolean
  cancelAt?: number | null
  items?: number
  metadata?: Record<string, string>
}

/** A subscription: https://docs.stripe.com/api/subscriptions/object (basil and later). */
export function subscription(input: SubscriptionInput) {
  const {
    id,
    customer,
    plan,
    status,
    period,
    cancelAtPeriodEnd = false,
    cancelAt = null,
    items = 1,
    metadata = {},
  } = input
  const item = () => ({
    id: `si_test_${hex()}`,
    object: 'subscription_item',
    subscription: id,
    quantity: 1,
    current_period_start: period.start,
    current_period_end: period.end,
    price: {
      id: `price_test_${plan}`,
      object: 'price',
      active: true,
      currency: 'eur',
      type: 'recurring',
      lookup_key: plan,
      metadata: {},
    },
  })
  return {
    id,
    object: 'subscription',
    livemode: false,
    customer,
    status,
    currency: 'eur',
    cancel_at_period_end: cancelAtPeriodEnd,
    cancel_at: cancelAt,
    metadata,
    items: {
      object: 'list',
      has_more: false,
      data: Array.from({ length: items }, item),
    },
  }
}
