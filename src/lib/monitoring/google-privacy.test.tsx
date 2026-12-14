import { render, screen } from '@testing-library/react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { refusal, requests, SESSION_KEY, startAuthServer } from '@/test/auth-server'
import { errors, sent, startWithFakeTransport, waitForTraces } from '@/test/monitoring'

// Alone in its file: the SDK hooks `fetch` at each start, and the application starts it once.
const CODE = 'opaque-code'
const VERIFIER = 'fictitious-verifier'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('the code of a return from Google never reaches a report, a trace or the console', async () => {
  const printed = (['debug', 'error', 'info', 'log', 'warn'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  )
  localStorage.setItem(`${SESSION_KEY}-code-verifier`, JSON.stringify(VERIFIER))
  window.history.replaceState(null, '', `/connexion?code=${CODE}`)
  const server = startAuthServer()
  // The message of the server repeats the code.
  server.answer(refusal(500, 'unexpected_failure', `code ${CODE} failed`))
  startWithFakeTransport()

  // The client reads the address when it loads.
  const { reportError, traceRoutes } = await import('@/lib/monitoring')
  const { routes } = await import('@/routes')
  reportError(new Error(`Failed on ${window.location.href}`))
  const router = createBrowserRouter(routes)
  traceRoutes(router)
  render(<RouterProvider router={router} />)
  await screen.findByRole('alert')

  expect(requests).toMatchObject([{ body: { auth_code: CODE } }])
  expect(window.location.href).not.toContain(CODE)
  await waitForTraces(1)
  await vi.waitFor(() => expect(errors()).toHaveLength(1))
  expect(sent.join('\n')).toContain('/connexion')
  for (const secret of [CODE, VERIFIER]) {
    expect(sent.join('\n')).not.toContain(secret)
    for (const spy of printed) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret)
  }
})
