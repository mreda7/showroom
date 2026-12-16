import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { rememberOffer } from '@/lib/checkout'
import { reportError } from '@/lib/monitoring'
import { DRAFT_KEY } from '@/lib/vehicle-draft'
import {
  ledgerEntry,
  ledgerRequests,
  offerList,
  openSession,
  profileRequests,
  requests,
  serverCalls,
  startAuthServer,
  subscriptionRequests,
  subscriptionRows,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const SESSION_ID = 'cs_test_a1B2c3D4e5'
const ADDRESS = `/paiement?session_id=${SESSION_ID}`
const PENDING = 'Paiement en cours de validation'
const PENDING_TEXT = 'Vos packs seront ajoutés dès la confirmation du paiement.'
const SLOW = 'La confirmation prend plus de temps que prévu.'
const CHECK_AGAIN = 'Vérifier à nouveau'
const CONFIRMED = 'Paiement confirmé'
const RESUME = 'Reprendre mon véhicule'
const ERROR = 'Impossible de vérifier le paiement.'
const RETRY = 'Réessayer'
const INVALID = 'Lien de paiement invalide.'
/** The server repeats the reference in its message: it must not reach a report. */
const FAILURE = {
  status: 500,
  body: { code: 'XX000', message: `failed for checkout:${SESSION_ID}` },
}

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
  // The offer chosen in this tab: the Discovery Pack, unless a test says otherwise.
  rememberOffer('discovery')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
  sessionStorage.clear()
})

const heading = () => screen.getByRole('heading', { level: 1 })

async function openPayment(address = ADDRESS) {
  const router = open(address)
  await findTitle(PENDING)
  await waitFor(() => {
    expect(ledgerRequests).toHaveLength(1)
  })
  return router
}

test('the page reads the ledger entry of its Checkout session, and says the payment is pending', async () => {
  await openPayment()

  expect(screen.getByText(PENDING_TEXT)).toHaveAttribute('role', 'status')
  expect(ledgerRequests[0]?.query.get('reference')).toBe(`eq.checkout:${SESSION_ID}`)
  expect(screen.queryByText(SLOW)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: CHECK_AGAIN })).not.toBeInTheDocument()
})

test('the focus starts on the heading', async () => {
  await openPayment()

  await waitFor(() => {
    expect(heading()).toHaveFocus()
  })
})

test('the page reads every 2 s while the payment is pending', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await openPayment()

  await vi.advanceTimersByTimeAsync(2_000)
  expect(ledgerRequests).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(ledgerRequests).toHaveLength(3)
  expect(screen.getByText(PENDING_TEXT)).toBeVisible()
})

test('after 60 s still pending, the page says it is slow, stops, and "Vérifier à nouveau" starts the 60 s again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await openPayment()

  await vi.advanceTimersByTimeAsync(58_000)
  expect(screen.queryByText(SLOW)).not.toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await screen.findByText(SLOW)).toBeVisible()
  expect(heading()).toHaveTextContent(PENDING)
  const reads = ledgerRequests.length
  expect(reads).toBeLessThanOrEqual(31)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ledgerRequests).toHaveLength(reads)

  fireEvent.click(screen.getByRole('button', { name: CHECK_AGAIN }))
  await waitFor(() => {
    expect(ledgerRequests).toHaveLength(reads + 1)
  })
  expect(screen.queryByText(SLOW)).not.toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(ledgerRequests).toHaveLength(reads + 2)
  await vi.advanceTimersByTimeAsync(58_000)
  expect(await screen.findByText(SLOW)).toBeVisible()
})

test('once the entry exists, the page shows the amount added and a link back to the vehicle', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerLedger(ledgerEntry(7))
  server.answerNextLedger(ledgerEntry())
  await openPayment()

  await vi.advanceTimersByTimeAsync(2_000)
  expect(await findTitle(CONFIRMED)).toBeVisible()
  expect(screen.getByText('7 packs ajoutés à votre solde.')).toBeVisible()
  expect(screen.getByRole('link', { name: RESUME })).toHaveAttribute(
    'href',
    '/vehicules/nouveau?etape=details',
  )
  expect(screen.queryByText(PENDING_TEXT)).not.toBeInTheDocument()
  await waitFor(() => {
    expect(heading()).toHaveFocus()
  })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ledgerRequests).toHaveLength(2)
})

test('the credited state is announced', async () => {
  server.answerLedger(ledgerEntry(7))
  open(ADDRESS)

  const added = await screen.findByText('7 packs ajoutés à votre solde.')
  expect(added.closest('[role="status"]')).not.toBeNull()
})

test('after 3 failed reads in a row, the page shows an error, reports only the status and the code, and "Réessayer" reads again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerLedger(FAILURE)
  await openPayment()

  await vi.advanceTimersByTimeAsync(2_000)
  expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await screen.findByText(ERROR)).toHaveAttribute('role', 'alert')
  expect(ledgerRequests).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ledgerRequests).toHaveLength(3)

  const reported = vi.mocked(reportError).mock.calls.map(([error]) => String(error))
  expect(reported.length).toBeGreaterThan(0)
  for (const report of reported) {
    expect(report).toContain('500 XX000')
    expect(report).not.toContain(SESSION_ID)
  }

  server.answerLedger(ledgerEntry(7))
  fireEvent.click(screen.getByRole('button', { name: RETRY }))
  expect(await findTitle(CONFIRMED)).toBeVisible()
  expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
})

test('a successful read between failures starts the count again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerNextLedger(FAILURE, FAILURE, ledgerEntry(), FAILURE, FAILURE)
  await openPayment()

  await vi.advanceTimersByTimeAsync(10_000)
  expect(ledgerRequests).toHaveLength(6)
  expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
})

test('reads without network count as failures, and are not reported', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerLedger('offline')
  open(ADDRESS)
  await findTitle(PENDING)

  await vi.advanceTimersByTimeAsync(4_000)
  expect(await screen.findByText(ERROR)).toHaveAttribute('role', 'alert')
  expect(reportError).not.toHaveBeenCalled()
})

test.each([
  ['no session id', '/paiement'],
  ['an empty session id', '/paiement?session_id='],
  ['an id of another kind', '/paiement?session_id=pi_test_a1B2c3'],
  ['an id with a forbidden character', '/paiement?session_id=cs_test-a1B2c3'],
  ['an id too long', `/paiement?session_id=cs_${'a'.repeat(201)}`],
])('%s shows an invalid link, and reads nothing', async (_, address) => {
  open(address)

  expect(await screen.findByText(INVALID)).toBeVisible()
  expect(screen.getByRole('link', { name: /offres/i })).toHaveAttribute('href', '/offres')
  expect(screen.queryByText(PENDING_TEXT)).not.toBeInTheDocument()
  expect(ledgerRequests).toHaveLength(0)
})

test('the page only reads the ledger: no write and no function call', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerNextLedger(ledgerEntry(), FAILURE)
  server.answerLedger(ledgerEntry(7))
  await openPayment()

  await vi.advanceTimersByTimeAsync(4_000)
  await findTitle(CONFIRMED)

  expect(ledgerRequests).toHaveLength(3)
  for (const { method, query } of ledgerRequests) {
    expect(method).toBe('GET')
    expect(query.get('select')).toBeTruthy()
  }
  expect(serverCalls).toEqual([])
  expect(requests).toEqual([])
  for (const { method } of profileRequests) expect(method).toBe('GET')
})

test('the page never reads, changes or clears the draft', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const draft = JSON.stringify({ details: { make: 'Peugeot' }, photos: [] })
  sessionStorage.setItem(DRAFT_KEY, draft)
  const touched = (['getItem', 'setItem', 'removeItem', 'clear'] as const).map((name) =>
    vi.spyOn(Storage.prototype, name),
  )
  server.answerNextLedger(ledgerEntry())
  server.answerLedger(ledgerEntry(7))
  await openPayment()

  await vi.advanceTimersByTimeAsync(2_000)
  await findTitle(CONFIRMED)

  for (const spy of touched) {
    for (const [key] of spy.mock.calls) expect(key).not.toBe(DRAFT_KEY)
  }
  expect(touched[3]?.mock.calls.length).toBe(0)
  expect(sessionStorage.getItem(DRAFT_KEY)).toBe(draft)
})

const SUBSCRIPTION_SESSION = 'cs_test_Sub5cr1pt10n'
const ACTIVATED = 'Abonnement activé.'

/**
 * Chooses a plan on the offers page; the simulated Checkout sends the browser back to this page.
 * `beforeReturn` sets the answers of the server once the offers are left.
 */
async function subscribe(plan: 'Starter' | 'Pro', beforeReturn?: () => void) {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  const url = `${window.location.origin}/paiement?session_id=${SUBSCRIPTION_SESSION}`
  server.answerOffers(offerList({ starter: { available: true }, pro: { available: true } }))
  server.answerCheckout({ status: 200, body: { url, reused: false } })
  const router = open('/offres')
  const offer = await screen.findByRole('region', { name: plan })
  fireEvent.click(within(offer).getByRole('button'))
  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(url)
  })
  // The offers page reads the subscriptions too: only the reads of this page count.
  subscriptionRequests.length = 0
  beforeReturn?.()
  await router.navigate(`/paiement?session_id=${SUBSCRIPTION_SESSION}`)
  await findTitle(PENDING)
  await waitFor(() => {
    expect(subscriptionRequests).toHaveLength(1)
  })
  return router
}

test.each(['Starter', 'Pro'] as const)(
  'for a %s session, the page reads the subscriptions every 2 s, not the ledger',
  async (plan) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await subscribe(plan)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(subscriptionRequests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(subscriptionRequests).toHaveLength(3)
    expect(ledgerRequests).toHaveLength(0)
    expect(screen.queryByText(PENDING_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(ACTIVATED)).not.toBeInTheDocument()
  },
)

test('once a non-ended subscription exists, the page says it is active, with a link to the vehicles', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await subscribe('Starter', () => {
    server.answerNextSubscriptions(subscriptionRows(), subscriptionRows({ status: 'canceled' }))
    server.answerSubscriptions(subscriptionRows({ status: 'active' }))
  })

  await vi.advanceTimersByTimeAsync(2_000)
  expect(screen.queryByText(ACTIVATED)).not.toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await screen.findByText(ACTIVATED)).toBeVisible()
  expect(screen.getByText(ACTIVATED).closest('[role="status"]')).not.toBeNull()
  expect(screen.getByRole('link', { name: 'Voir mon abonnement' })).toHaveAttribute(
    'href',
    '/vehicules',
  )
  expect(screen.queryByText(/packs ajoutés/)).not.toBeInTheDocument()
  const reads = subscriptionRequests.length
  await vi.advanceTimersByTimeAsync(10_000)
  expect(subscriptionRequests).toHaveLength(reads)
})

test('for a subscription, the reads stop after 60 s, and "Vérifier à nouveau" reads again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await subscribe('Pro')

  await vi.advanceTimersByTimeAsync(60_000)
  expect(await screen.findByText(SLOW)).toBeVisible()
  const reads = subscriptionRequests.length
  await vi.advanceTimersByTimeAsync(10_000)
  expect(subscriptionRequests).toHaveLength(reads)

  server.answerSubscriptions(subscriptionRows({ plan: 'pro' }))
  fireEvent.click(screen.getByRole('button', { name: CHECK_AGAIN }))

  expect(await screen.findByText(ACTIVATED)).toBeVisible()
})

test('after choosing the Discovery Pack, the page reads the ledger again, not the subscriptions', async () => {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  const url = `${window.location.origin}${ADDRESS}`
  server.answerCheckout({ status: 200, body: { url, reused: false } })
  const router = open('/offres')
  fireEvent.click(await screen.findByRole('button', { name: 'Choisir le Pack Découverte' }))
  await waitFor(() => {
    expect(assign).toHaveBeenCalledWith(url)
  })
  subscriptionRequests.length = 0

  await router.navigate(ADDRESS)

  await waitFor(() => {
    expect(ledgerRequests).toHaveLength(1)
  })
  expect(screen.getByText(PENDING_TEXT)).toBeVisible()
  expect(subscriptionRequests).toHaveLength(0)
})

const UNKNOWN_TEXT = 'Votre achat sera pris en compte dès la confirmation du paiement.'

test.each([
  ['storage holds no offer', () => sessionStorage.clear()],
  [
    'storage is off',
    () => {
      // Only the offer: the session of the user lives in storage too.
      const getItem = Storage.prototype.getItem
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
        if (key === 'showroom:checkout-offer') throw new Error('SecurityError')
        return getItem.call(this, key)
      })
    },
  ],
])(
  'when %s, the page reads both the ledger and the subscriptions, and a subscription confirms it',
  async (_, forget) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    forget()
    open(`/paiement?session_id=${SUBSCRIPTION_SESSION}`)
    await findTitle(PENDING)
    await waitFor(() => {
      expect(subscriptionRequests).toHaveLength(1)
    })
    expect(ledgerRequests).toHaveLength(1)
    expect(screen.getByText(UNKNOWN_TEXT)).toHaveAttribute('role', 'status')

    server.answerSubscriptions(subscriptionRows({ status: 'active' }))
    await vi.advanceTimersByTimeAsync(2_000)

    expect(await screen.findByText(ACTIVATED)).toBeVisible()
    expect(screen.queryByText(/packs ajoutés/)).not.toBeInTheDocument()
  },
)

test('when storage holds no offer, a ledger entry of the session confirms the packs', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  sessionStorage.clear()
  server.answerLedger(ledgerEntry(7))
  open(ADDRESS)

  expect(await screen.findByText('7 packs ajoutés à votre solde.')).toBeVisible()
  expect(screen.queryByText(ACTIVATED)).not.toBeInTheDocument()
})
