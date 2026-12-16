import { render, screen } from '@testing-library/react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { reportError, traceRoutes } from '@/lib/monitoring'
import { routes } from '@/routes'
import { ledgerRequests, openSession, startAuthServer } from '@/test/auth-server'
import { errors, sent, startWithFakeTransport, waitForTraces } from '@/test/monitoring'

// Alone in its file: the SDK hooks `fetch` at each start, and the application starts it once.
const SESSION_ID = 'cs_test_opaqueSession42'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('the Checkout session id of the payment page never reaches a report, a trace or the console', async () => {
  const printed = (['debug', 'error', 'info', 'log', 'warn'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  )
  window.history.replaceState(null, '', `/paiement?session_id=${SESSION_ID}`)
  const server = startAuthServer()
  openSession()
  // The message of the server repeats the reference.
  server.answerLedger({
    status: 500,
    body: { code: 'XX000', message: `failed for checkout:${SESSION_ID}` },
  })
  startWithFakeTransport()
  reportError(new Error(`Failed on ${window.location.href}`))

  const router = createBrowserRouter(routes)
  traceRoutes(router)
  render(<RouterProvider router={router} />)
  await screen.findByRole('heading', { level: 1, name: 'Paiement en cours de validation' })
  await vi.waitFor(() => expect(ledgerRequests.length).toBeGreaterThan(0))

  await waitForTraces(1)
  await vi.waitFor(() => expect(errors().length).toBeGreaterThanOrEqual(2))
  expect(sent.join('\n')).toContain('/paiement')
  expect(sent.join('\n')).not.toContain(SESSION_ID)
  for (const spy of printed) expect(JSON.stringify(spy.mock.calls)).not.toContain(SESSION_ID)
})
