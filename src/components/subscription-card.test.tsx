import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  openSession,
  PORTAL_URL,
  portalRequests,
  startAuthServer,
  subscriptionRequests,
  subscriptionRows,
  vehicleList,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const MANAGE = 'Gérer mon abonnement'
const PORTAL_ERROR = 'Le portail de paiement est indisponible. Réessayez plus tard.'
/** In Paris, this instant is already the 1st of February. */
const END = '2027-01-31T23:30:00+00:00'
const END_DAY = '1 février 2027'

let server: ReturnType<typeof startAuthServer>
let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
  server = startAuthServer()
  server.answerVehicle(vehicleList())
  openSession()
  assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const card = () => screen.getByRole('region', { name: 'Abonnement' })
const manage = () => within(card()).getByRole('button', { name: MANAGE })

async function openCard(address = '/vehicules') {
  const router = open(address)
  await findTitle('Mes véhicules')
  await waitFor(() => {
    expect(subscriptionRequests).toHaveLength(1)
  })
  return router
}

test('while the subscription is read, the card says it loads', async () => {
  server.answerSubscriptions('pending')
  await openCard()

  expect(within(card()).getByRole('status')).toHaveTextContent('Chargement…')
  expect(within(card()).queryByRole('button')).not.toBeInTheDocument()
})

test('without a subscription, the card says so and links to the offers', async () => {
  await openCard()

  expect(await within(card()).findByText('Aucun abonnement.')).toBeVisible()
  expect(within(card()).getByRole('link', { name: 'Voir les offres' })).toHaveAttribute(
    'href',
    '/offres',
  )
  expect(within(card()).queryByRole('button', { name: MANAGE })).not.toBeInTheDocument()
  expect(card()).not.toHaveTextContent(/\d/)
})

test('an ended subscription is no subscription', async () => {
  server.answerSubscriptions(subscriptionRows({ status: 'canceled' }))
  await openCard()

  expect(await within(card()).findByText('Aucun abonnement.')).toBeVisible()
})

test.each([
  ['starter', 'Formule Starter'],
  ['pro', 'Formule Pro'],
] as const)('an active %s plan shows its name and the renewal day', async (plan, name) => {
  server.answerSubscriptions(subscriptionRows({ plan, current_period_end: END }))
  await openCard()

  expect(await within(card()).findByText(name)).toBeVisible()
  expect(card()).toHaveTextContent(`Renouvellement le ${END_DAY}`)
  expect(manage()).toBeEnabled()
  expect(within(card()).queryByRole('alert')).not.toBeInTheDocument()
  expect(card()).not.toHaveTextContent('Résiliation')
})

test('a cancellation scheduled shows its day, and that the plan stays active until then', async () => {
  server.answerSubscriptions(
    subscriptionRows({ plan: 'pro', current_period_end: END, cancel_at_period_end: true }),
  )
  await openCard()

  expect(await within(card()).findByText('Formule Pro')).toBeVisible()
  expect(card()).toHaveTextContent(`Résiliation le ${END_DAY}`)
  expect(card()).toHaveTextContent('Votre formule reste active jusqu’à cette date.')
  expect(card()).not.toHaveTextContent('Renouvellement')
  expect(manage()).toBeEnabled()
})

test.each(['past_due', 'unpaid', 'paused'])(
  'a %s subscription says the payment failed',
  async (status) => {
    server.answerSubscriptions(subscriptionRows({ status, current_period_end: END }))
    await openCard()

    expect(await within(card()).findByRole('alert')).toHaveTextContent('Paiement échoué')
    expect(card()).toHaveTextContent('Mettez à jour votre carte dans le portail.')
    expect(card()).not.toHaveTextContent('Renouvellement')
    expect(manage()).toBeEnabled()
  },
)

test('an incomplete subscription says the payment is being validated', async () => {
  server.answerSubscriptions(subscriptionRows({ status: 'incomplete' }))
  await openCard()

  expect(await within(card()).findByText('Paiement en cours de validation.')).toBeVisible()
  expect(card()).not.toHaveTextContent('Paiement échoué')
  expect(card()).not.toHaveTextContent('Renouvellement')
  expect(manage()).toBeEnabled()
})

test('an unreadable subscription can be read again, and only its status and code are reported', async () => {
  server.answerNextSubscriptions({
    status: 500,
    body: { code: 'XX000', message: 'failed for plan starter' },
  })
  server.answerSubscriptions(subscriptionRows({ current_period_end: END }))
  await openCard()

  expect(await within(card()).findByRole('alert')).toHaveTextContent('Abonnement indisponible.')
  expect(reportError).toHaveBeenCalledTimes(1)
  const report = String(vi.mocked(reportError).mock.lastCall?.[0])
  expect(report).toContain('500 XX000')
  expect(report).not.toContain('starter')

  fireEvent.click(within(card()).getByRole('button', { name: 'Réessayer' }))

  expect(await within(card()).findByText('Formule Starter')).toBeVisible()
  expect(within(card()).queryByRole('alert')).not.toBeInTheDocument()
  expect(subscriptionRequests).toHaveLength(2)
})

test('an offline read is explained the same way, without a report', async () => {
  server.answerSubscriptions('offline')
  await openCard()

  expect(await within(card()).findByRole('alert')).toHaveTextContent('Abonnement indisponible.')
  expect(reportError).not.toHaveBeenCalled()
})

test('"Gérer mon abonnement" opens the customer portal of the server', async () => {
  server.answerSubscriptions(subscriptionRows({}))
  await openCard()

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(PORTAL_URL)
  })
  expect(portalRequests).toEqual([{ owner: 'fictitious-user', body: {} }])
  expect(reportError).not.toHaveBeenCalled()
})

test('the button is disabled while the portal opens, and a second press sends nothing', async () => {
  server.answerSubscriptions(subscriptionRows({}))
  server.answerPortal('pending')
  await openCard()

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  await waitFor(() => {
    expect(manage()).toBeDisabled()
  })
  fireEvent.click(manage())
  expect(portalRequests).toHaveLength(1)
})

test.each([
  'https://evil.example.test/portal',
  'https://billing.stripe.com.evil.example.test/p',
  'javascript:alert(1)',
])('a foreign portal URL %s is refused with the portal error', async (url) => {
  server.answerSubscriptions(subscriptionRows({}))
  server.answerPortal({ status: 200, body: { url } })
  await openCard()

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  expect(await within(card()).findByRole('alert')).toHaveTextContent(PORTAL_ERROR)
  expect(assign).not.toHaveBeenCalled()
  expect(String(vi.mocked(reportError).mock.lastCall?.[0])).not.toContain(url)
  expect(manage()).toBeEnabled()
})

test.each([
  ['a refusal', { status: 503, body: { error: 'payments_unavailable' } } as const],
  ['no answer', 'offline' as const],
])('%s of the portal shows the portal error', async (_, answer) => {
  server.answerSubscriptions(subscriptionRows({}))
  server.answerPortal(answer)
  await openCard()

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  expect(await within(card()).findByRole('alert')).toHaveTextContent(PORTAL_ERROR)
  expect(assign).not.toHaveBeenCalled()
  expect(manage()).toBeEnabled()
  expect(reportError).not.toHaveBeenCalled()
})

test('a portal error reports its status and code, never the plan or the date', async () => {
  server.answerSubscriptions(subscriptionRows({ plan: 'pro', current_period_end: END }))
  server.answerPortal({ status: 409, body: { error: 'no_customer' } })
  await openCard()

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  await within(card()).findByRole('alert')
  const report = String(vi.mocked(reportError).mock.lastCall?.[0])
  expect(report).toContain('409 no_customer')
  expect(report).not.toMatch(/pro|2027/i)
})

test('back from the portal in the browser history, the card is read again', async () => {
  server.answerSubscriptions(subscriptionRows({}))
  server.answerPortal('pending')
  await openCard()
  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))
  await waitFor(() => {
    expect(manage()).toBeDisabled()
  })
  server.answerSubscriptions(subscriptionRows({ cancel_at_period_end: true }))

  const restored = new Event('pageshow')
  Object.defineProperty(restored, 'persisted', { value: true })
  window.dispatchEvent(restored)

  expect(await within(card()).findByText(/Résiliation le/)).toBeVisible()
  expect(subscriptionRequests).toHaveLength(2)
  expect(manage()).toBeEnabled()
})

test('the return address of the simulated portal is replaced by the list of vehicles', async () => {
  const router = await openCard('/vehicules?portail=simule')

  await waitFor(() => {
    expect(router.state.location.search).toBe('')
  })
  expect(router.state.location.pathname).toBe('/vehicules')
})

test('a portal page of the app itself opens in the app, and the card is read again', async () => {
  server.answerSubscriptions(subscriptionRows({}))
  server.answerPortal({
    status: 200,
    body: { url: `${window.location.origin}/vehicules?portail=simule` },
  })
  const router = await openCard()
  server.answerSubscriptions(subscriptionRows({ cancel_at_period_end: true }))

  fireEvent.click(await within(card()).findByRole('button', { name: MANAGE }))

  expect(await within(card()).findByText(/Résiliation le/)).toBeVisible()
  expect(assign).not.toHaveBeenCalled()
  expect(subscriptionRequests).toHaveLength(2)
  expect(router.state.location.pathname).toBe('/vehicules')
  await waitFor(() => {
    expect(router.state.location.search).toBe('')
  })
  expect(manage()).toBeEnabled()
})
