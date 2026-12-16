// Reads the Stripe subscriptions and invoices that the webhook uses, field by field: nothing else
// passes, and no billing detail (email, address, invoice URL or PDF) is read.
//
// Field paths checked on 2026-12-16, for the API version 2025-03-31.basil and later:
// - https://docs.stripe.com/api/invoices/object: `customer`, `status`, `billing_reason`, `currency`,
//   `amount_paid`, `parent.subscription_details.subscription`, `lines.has_more`, `lines.data[].quantity`,
//   `lines.data[].period.end`, `lines.data[].pricing.price_details.price`;
// - https://docs.stripe.com/api/subscriptions/object: `customer`, `status`, `cancel_at_period_end`,
//   `cancel_at`, `items.has_more`, `items.data[].price.lookup_key`, `items.data[].current_period_end`;
// - https://docs.stripe.com/changelog (2025-03-31.basil): the subscription of an invoice moved to
//   `parent.subscription_details`, the price of a line to `pricing.price_details`, and the current
//   period of a subscription to its items;
// - https://docs.stripe.com/billing/subscriptions/webhooks: `invoice.paid` for each paid period, with
//   `billing_reason` `subscription_create` then `subscription_cycle`.

import type { Plan, PlanPrice } from '../_shared/payments.ts'

type Fields = Record<string, unknown>

const PLANS: readonly string[] = ['starter', 'pro']
const STATUSES = [
  'incomplete',
  'incomplete_expired',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
] as const
const GRANTED_REASONS: readonly unknown[] = ['subscription_create', 'subscription_cycle']

export type SubscriptionStatus = (typeof STATUSES)[number]

const fields = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= 255

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** The single item of a list, or null when it has none or more than one. */
function single(list: unknown): Fields | null {
  const { data, has_more } = fields(list) ?? {}
  if (has_more !== false || !Array.isArray(data) || data.length !== 1) return null
  return fields(data[0])
}

/** The ids of a subscription or an invoice of an event, or null when it is not one. */
export function readIds(object: Fields, kind: 'subscription' | 'invoice') {
  const { object: type, id, customer } = object
  if (type !== kind || !isId(id) || !isId(customer)) return null
  return { id, customer }
}

export interface SubscriptionState {
  plan: Plan
  status: SubscriptionStatus
  periodEnd: Date
  cancelAtPeriodEnd: boolean
}

/**
 * The state of the subscription `id` of `customer` that the provider answered: `unknown_price` when its
 * price is not a plan or it has not exactly one item, null when it is outside the contract.
 */
export function readSubscription(
  current: unknown,
  id: string,
  customer: string,
): SubscriptionState | 'unknown_price' | null {
  const subscription = fields(current)
  if (!subscription || subscription.id !== id || subscription.customer !== customer) return null
  const { status, cancel_at_period_end, cancel_at } = subscription
  if (!STATUSES.includes(status as SubscriptionStatus)) return null
  const item = single(subscription.items)
  const plan = fields(item?.price)?.lookup_key
  if (!item || typeof plan !== 'string' || !PLANS.includes(plan)) return 'unknown_price'
  if (!isTime(item.current_period_end)) return null
  return {
    plan: plan as Plan,
    status: status as SubscriptionStatus,
    periodEnd: new Date(item.current_period_end * 1000),
    cancelAtPeriodEnd:
      cancel_at_period_end === true || (cancel_at !== null && cancel_at !== undefined),
  }
}

/** Whether the invoice pays a creation or a renewal of a subscription, so may grant. */
export function grantsCredits(invoice: Fields): boolean {
  const subscription = fields(fields(invoice.parent)?.subscription_details)?.subscription
  return (
    invoice.status === 'paid' &&
    GRANTED_REASONS.includes(invoice.billing_reason) &&
    isId(subscription)
  )
}

export interface InvoiceGrantOf {
  credits: number
  expires: Date
}

/**
 * The credits of a paid invoice and their expiry, the end of the period of its line: `unknown_price`
 * when it has not exactly one line of a plan Price, `invoice_mismatch` when its quantity, currency or
 * amount is not the one of the Price, null when it is outside the contract.
 */
export function readInvoiceGrant(
  invoice: Fields,
  plans: PlanPrice[],
): InvoiceGrantOf | 'unknown_price' | 'invoice_mismatch' | null {
  const line = single(invoice.lines)
  const priceId = fields(fields(line?.pricing)?.price_details)?.price
  const plan = plans.find(({ price }) => price === priceId)
  if (!line || !plan) return 'unknown_price'
  if (
    line.quantity !== 1 ||
    invoice.currency !== plan.currency ||
    invoice.amount_paid !== plan.amountPaid
  ) {
    return 'invoice_mismatch'
  }
  const end = fields(line.period)?.end
  if (!isTime(end)) return null
  return { credits: plan.credits, expires: new Date(end * 1000) }
}
