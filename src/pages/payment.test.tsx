import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { DRAFT_KEY } from '@/lib/vehicle-draft'
import {
  ledgerEntry,
  ledgerRequests,
  openSession,
  profileRequests,
  requests,
  serverCalls,
  startAuthServer,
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
