import { beforeEach, expect, test, vi } from 'vitest'

import { supabase } from '@/lib/supabase'
import { openBillingPortal, readSubscription } from '@/lib/subscription'
import {
  openSession,
  PORTAL_URL,
  portalRequests,
  startAuthServer,
  subscriptionRequests,
  subscriptionRows,
} from '@/test/auth-server'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

const APP_ORIGIN = 'https://app.example.test'
const END = '2027-01-16T10:00:00+00:00'

test('the subscriptions are read newest first, with the plan, status, end and cancellation only', async () => {
  await readSubscription(supabase)

  const query = subscriptionRequests[0]
  expect(query?.get('select')).toBe('plan,status,current_period_end,cancel_at_period_end')
  expect(query?.get('order')).toBe('created_at.desc')
})

test('no row is no subscription', async () => {
  expect(await readSubscription(supabase)).toBeNull()
})

test('only ended subscriptions are no subscription', async () => {
  server.answerSubscriptions(
    subscriptionRows({ status: 'canceled' }, { status: 'incomplete_expired' }),
  )

  expect(await readSubscription(supabase)).toBeNull()
})

test.each(['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused'])(
  'a %s subscription is returned',
  async (status) => {
    server.answerSubscriptions(subscriptionRows({ plan: 'pro', status, current_period_end: END }))

    expect(await readSubscription(supabase)).toEqual({
      plan: 'pro',
      status,
      current_period_end: END,
      cancel_at_period_end: false,
    })
  },
)

test('the first non-ended row is returned, after a newer ended one', async () => {
  server.answerSubscriptions(
    subscriptionRows(
      { plan: 'pro', status: 'canceled' },
      { plan: 'starter', status: 'past_due', cancel_at_period_end: true },
    ),
  )

  expect(await readSubscription(supabase)).toMatchObject({
    plan: 'starter',
    status: 'past_due',
    cancel_at_period_end: true,
  })
})

test('a refused read is unreadable, and only its status and code are told', async () => {
  server.answerSubscriptions({ status: 500, body: { code: 'XX000', message: 'plan starter' } })
  const onRefused = vi.fn()

  expect(await readSubscription(supabase, onRefused)).toBe('unreadable')
  expect(onRefused).toHaveBeenCalledWith('500 XX000')
})

test('a read without answer is a network failure', async () => {
  server.answerSubscriptions('offline')
  const onRefused = vi.fn()

  expect(await readSubscription(supabase, onRefused)).toBe('network')
  expect(onRefused).not.toHaveBeenCalled()
})

test('the portal of the server is opened for the user of the page, with an empty body', async () => {
  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'accepted',
    url: PORTAL_URL,
  })
  expect(portalRequests).toEqual([{ owner: 'fictitious-user', body: {} }])
})

test('a portal URL of the app itself is accepted', async () => {
  const url = `${APP_ORIGIN}/vehicules?portail=simule`
  server.answerPortal({ status: 200, body: { url } })

  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'accepted',
    url,
  })
})

test.each([
  'https://evil.example.test/portal',
  'https://billing.stripe.com.evil.example.test/p',
  'http://billing.stripe.com/p/session/test',
  `${APP_ORIGIN}.evil.example.test/`,
  'javascript:alert(1)',
])('a foreign portal URL %s is refused, without the URL in the detail', async (url) => {
  server.answerPortal({ status: 200, body: { url } })

  const answer = await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)

  expect(answer).toEqual({ result: 'unexpected', detail: 'billing-portal foreign url' })
})

test('an answer without URL is unexpected', async () => {
  server.answerPortal({ status: 200, body: {} })

  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'unexpected',
    detail: 'billing-portal without url',
  })
})

test('a portal without answer is a network failure', async () => {
  server.answerPortal('offline')

  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'network',
  })
})

test('payments unavailable is told apart', async () => {
  server.answerPortal({ status: 503, body: { error: 'payments_unavailable' } })

  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'unavailable',
  })
})

test('another refusal is unexpected, with its status and code only', async () => {
  server.answerPortal({ status: 409, body: { error: 'no_customer', customer: 'cus_secret' } })

  expect(await openBillingPortal(supabase, 'fictitious-user', APP_ORIGIN)).toEqual({
    result: 'unexpected',
    detail: 'billing-portal 409 no_customer',
  })
})
