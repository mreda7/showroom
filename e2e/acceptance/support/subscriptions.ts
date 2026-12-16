import { createHmac } from 'node:crypto'

import { createClient } from '@supabase/supabase-js'

import { STRIPE_VERSION } from '../../../supabase/functions/_shared/stripe.ts'
import { type Account } from './accounts.ts'
import { stack } from './stack.ts'
import { userIdOf } from './vehicle-pack.ts'

/** The value of `STRIPE_WEBHOOK_SECRET` in `supabase/config.jsonc`: local only, public. */
const WEBHOOK_SECRET = 'local-only-stripe-webhook'

const DAY_SECONDS = 24 * 60 * 60

export type Plan = 'starter' | 'pro'

export type SubscriptionStatus =
  | 'incomplete'
  | 'incomplete_expired'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'unpaid'
  | 'paused'
  | 'canceled'

/** A paid period, in unix seconds, as Stripe gives it. */
export interface Period {
  start: number
  end: number
}

export interface EventOptions {
  /** The id of the event, `evt_<uuid>` by default: a new one at each call. */
  eventId?: string
  /** When Stripe created the event, in unix seconds: now by default. */
  created?: number
  /** The secret that signs the event. */
  secret?: string
}

/** The header of Stripe: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. */
function stripeSignature(body: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${signature}`
}

/**
 * Sends an event of `type` about `object`, signed in the format of Stripe, to the webhook of the
 * local stack: the test plays Stripe, which the simulated payment provider does not call. Returns
 * the HTTP status.
 */
export async function deliverStripeEvent(
  type: string,
  object: object,
  { eventId, created, secret = WEBHOOK_SECRET }: EventOptions = {},
): Promise<number> {
  const body = JSON.stringify({
    id: eventId ?? `evt_${crypto.randomUUID()}`,
    object: 'event',
    api_version: STRIPE_VERSION,
    created: created ?? now(),
    type,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: { object },
  })
  const response = await fetch(`${stack.apiUrl}/functions/v1/stripe-webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': stripeSignature(body, secret),
    },
    body,
  })
  await response.body?.cancel()
  return response.status
}

export const now = () => Math.floor(Date.now() / 1000)

/** A month of the simulated catalogue, from `start`: 30 days. */
export function monthFrom(start: number): Period {
  return { start, end: start + 30 * DAY_SECONDS }
}

const hex = () => crypto.randomUUID().replaceAll('-', '')

/** The ID of the Price of a plan in the simulated catalogue of `supabase/functions/_shared/payments.ts`. */
const priceId = (plan: Plan) => `price_sim_${plan}`

/** A subscription offer as the function `offers` gives it: amounts in cents. */
export interface PlanOffer {
  credits: number
  amountExclVat: number
  amountInclVat: number
}

/**
 * The plans as the function `offers` gives them to `dealer`: the simulated catalogue, so that no
 * real price or pack count appears in a test.
 */
export async function readPlans(dealer: Account): Promise<Record<Plan, PlanOffer>> {
  const client = createClient(stack.apiUrl, stack.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await client.auth.signInWithPassword(dealer)
  if (error) throw error
  const response = await fetch(`${stack.apiUrl}/functions/v1/offers`, {
    headers: {
      apikey: stack.publishableKey,
      Authorization: `Bearer ${data.session.access_token}`,
    },
  })
  if (!response.ok) throw new Error(`offers answered ${response.status}`)
  const { offers } = (await response.json()) as { offers: ({ id: string } & PlanOffer)[] }
  const plan = (id: Plan): PlanOffer => {
    const offer = offers.find((candidate) => candidate.id === id)
    if (!offer) throw new Error(`No offer ${id}`)
    const { credits, amountExclVat, amountInclVat } = offer
    return { credits, amountExclVat, amountInclVat }
  }
  return { starter: plan('starter'), pro: plan('pro') }
}

/** The ids that the function `checkout` stored for `email`. */
export interface CheckoutIds {
  customerId: string
  /** The Checkout session of the plan, the latest one. */
  sessionId: string
}

/** Reads the ids of the last Checkout of `plan` with the service role: the table is closed to clients. */
export async function checkoutIdsOf(email: string, plan: Plan): Promise<CheckoutIds> {
  const userId = await userIdOf(email)
  const admin = createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const profile = await admin
    .from('garage_profiles')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .single()
  if (profile.error) throw profile.error
  const session = await admin
    .from('checkout_sessions')
    .select('stripe_session_id')
    .eq('user_id', userId)
    .eq('offer', plan)
    .not('stripe_session_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .single()
  if (session.error) throw session.error
  const customerId = profile.data.stripe_customer_id as string | null
  const sessionId = session.data.stripe_session_id as string | null
  if (!customerId || !sessionId) throw new Error('No Stripe customer or session')
  return { customerId, sessionId }
}

/** A new subscription id: Stripe creates it, and the simulated provider does not. */
export const newSubscriptionId = () => `sub_sim_${hex()}`

export interface InvoiceInput {
  customerId: string
  subscriptionId: string
  plan: Plan
  offer: PlanOffer
  billingReason: 'subscription_create' | 'subscription_cycle'
  /** The period that the invoice pays: the period of its line. */
  period: Period
  /** The id of the invoice: a new one by default. */
  id?: string
}

/** A paid invoice of a subscription, in the shape of the pinned API version. */
export function paidInvoice(input: InvoiceInput) {
  const { customerId, subscriptionId, plan, offer, billingReason, period } = input
  return {
    id: input.id ?? `in_sim_${hex()}`,
    object: 'invoice',
    livemode: false,
    customer: customerId,
    status: 'paid',
    billing_reason: billingReason,
    collection_method: 'charge_automatically',
    currency: 'eur',
    created: period.start,
    period_start: period.start,
    period_end: period.start,
    subtotal: offer.amountExclVat,
    total: offer.amountInclVat,
    amount_due: offer.amountInclVat,
    amount_paid: offer.amountInclVat,
    amount_remaining: 0,
    status_transitions: { paid_at: period.start },
    parent: {
      type: 'subscription_details',
      quote_details: null,
      subscription_details: { subscription: subscriptionId, metadata: {} },
    },
    lines: {
      object: 'list',
      has_more: false,
      data: [
        {
          id: `il_sim_${hex()}`,
          object: 'line_item',
          amount: offer.amountExclVat,
          currency: 'eur',
          quantity: 1,
          period,
          pricing: {
            type: 'price_details',
            price_details: { price: priceId(plan), product: `prod_sim_${plan}` },
            unit_amount_decimal: String(offer.amountExclVat),
          },
          parent: {
            type: 'subscription_item_details',
            invoice_item_details: null,
            subscription_item_details: {
              subscription: subscriptionId,
              subscription_item: `si_sim_${subscriptionId}`,
              invoice_item: null,
              proration: false,
            },
          },
        },
      ],
    },
  }
}

export interface SubscriptionInput {
  id: string
  customerId: string
  plan: Plan
  offer: PlanOffer
  status: SubscriptionStatus
  /** The current period: on the item since the API version 2025-03-31. */
  period: Period
  cancelAtPeriodEnd?: boolean
}

/** A subscription of `customer.subscription.*`, in the shape of the pinned API version. */
export function subscription(input: SubscriptionInput) {
  const { id, customerId, plan, offer, status, period, cancelAtPeriodEnd = false } = input
  const ended = status === 'canceled' || status === 'incomplete_expired'
  const canceling = cancelAtPeriodEnd || ended
  return {
    id,
    object: 'subscription',
    livemode: false,
    customer: customerId,
    status,
    currency: 'eur',
    collection_method: 'charge_automatically',
    created: period.start,
    start_date: period.start,
    billing_cycle_anchor: period.start,
    cancel_at_period_end: cancelAtPeriodEnd,
    cancel_at: cancelAtPeriodEnd ? period.end : null,
    canceled_at: canceling ? now() : null,
    ended_at: ended ? now() : null,
    trial_start: null,
    trial_end: null,
    metadata: {},
    items: {
      object: 'list',
      has_more: false,
      data: [
        {
          id: `si_sim_${id}`,
          object: 'subscription_item',
          subscription: id,
          quantity: 1,
          current_period_start: period.start,
          current_period_end: period.end,
          price: {
            id: priceId(plan),
            object: 'price',
            active: true,
            currency: 'eur',
            type: 'recurring',
            lookup_key: plan,
            unit_amount: offer.amountExclVat,
            recurring: { interval: 'month', interval_count: 1 },
            metadata: { credits: String(offer.credits) },
            product: `prod_sim_${plan}`,
          },
        },
      ],
    },
  }
}

const DAY = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/Paris',
})

/** The day of a unix time in Paris, as the app shows it: `16 décembre 2026`. */
export const formatDay = (seconds: number) => DAY.format(new Date(seconds * 1000))
