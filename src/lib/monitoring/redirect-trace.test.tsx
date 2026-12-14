import { act } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { traceRoutes } from '@/lib/monitoring'
import { routes } from '@/routes'
import { openSession, startAuthServer } from '@/test/auth-server'
import { startWithFakeTransport, traces, waitForTraces } from '@/test/monitoring'

// Alone in its file: the SDK hooks `fetch` at each start, and the application starts it once.
afterEach(() => {
  vi.unstubAllGlobals()
})

test('a page load that redirects sends one trace, named after the final route', async () => {
  // A signed-in user on the home page goes to the application.
  openSession()
  startAuthServer()
  startWithFakeTransport()
  const router = createMemoryRouter(routes)
  traceRoutes(router)
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<RouterProvider router={router} />))
  await waitForTraces(1)
  await new Promise((resolve) => setTimeout(resolve, 1200))
  act(() => root.unmount())

  expect(traces().map(({ transaction }) => transaction)).toEqual(['/vehicules/nouveau'])
})
