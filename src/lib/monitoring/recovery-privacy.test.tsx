import { fireEvent, render, screen } from '@testing-library/react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { reportError, traceRoutes } from '@/lib/monitoring'
import { routes } from '@/routes'
import { refusal, requests, startAuthServer } from '@/test/auth-server'
import { errors, sent, startWithFakeTransport, waitForTraces } from '@/test/monitoring'

// Alone in its file: the SDK hooks `fetch` at each start, and the application starts it once.
const TOKEN = 'opaque-hash'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('the token of a recovery link never reaches a report, a trace or the console', async () => {
  const printed = (['debug', 'error', 'info', 'log', 'warn'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  )
  window.history.replaceState(null, '', `/nouveau-mot-de-passe#token_hash=${TOKEN}&type=recovery`)
  const server = startAuthServer()
  // The message of the server repeats the token.
  server.answer(refusal(500, 'unexpected_failure', `token_hash ${TOKEN} failed`))
  startWithFakeTransport()
  reportError(new Error(`Failed on ${window.location.href}`))

  const router = createBrowserRouter(routes)
  traceRoutes(router)
  render(<RouterProvider router={router} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Continuer' }))
  await screen.findByRole('alert')

  expect(requests).toHaveLength(1)
  expect(window.location.href).not.toContain(TOKEN)
  await waitForTraces(1)
  await vi.waitFor(() => expect(errors()).toHaveLength(2))
  expect(sent.join('\n')).toContain('/nouveau-mot-de-passe')
  expect(sent.join('\n')).not.toContain(TOKEN)
  for (const spy of printed) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN)
})
