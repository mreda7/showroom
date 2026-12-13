import { setUser } from '@sentry/react'
import { createMemoryRouter } from 'react-router'
import { expect, test, vi } from 'vitest'

import { traceRoutes } from '@/lib/monitoring'
import {
  expectNoPersonalData,
  startWithFakeTransport,
  traces,
  waitForTraces,
} from '@/test/monitoring'
import {
  EMAIL,
  JWT,
  PERSONAL_TEXT,
  PHONE,
  PLATE,
  RECOVERY_LINKS,
  SIGNED_URL,
} from '@/test/personal-data'

// Alone in its file: the SDK hooks `fetch` again at each start, and the application starts it once.
const API = 'https://project.example.test'

const network = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}')))
vi.stubGlobal('fetch', network)

test('removes personal data from a trace and adds no header to its requests', async () => {
  window.history.replaceState(null, '', `/garages/42?code=opaque-code&email=${EMAIL}`)
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(RECOVERY_LINKS[2] ?? '')
  startWithFakeTransport()
  setUser({ email: EMAIL })
  const address = `/garages/42?code=opaque-code&email=${EMAIL}#access_token=opaque-access`
  traceRoutes(
    createMemoryRouter([{ path: '/garages/:id', element: null }], { initialEntries: [address] }),
  )

  await fetch(`${API}/rest/v1/vehicles?plate=eq.${PLATE}&phone=eq.${encodeURIComponent(PHONE)}`, {
    headers: { Authorization: `Bearer ${JWT}` },
  })
  await fetch(`${API}/rest/v1/vehicles/${PLATE}`, { method: 'PATCH', body: PERSONAL_TEXT })
  await fetch(SIGNED_URL)
  for (const link of RECOVERY_LINKS) await fetch(link)
  await waitForTraces(1)

  expectNoPersonalData()
  const requests = traces()[0]?.spans?.filter(({ op }) => op === 'http.client') ?? []
  expect(requests).toHaveLength(6)
  expect(requests.slice(0, 3).map(({ data }) => data)).toEqual([
    {
      'http.request.method': 'GET',
      'server.address': 'project.example.test',
      'url.path': '/rest/v1/vehicles',
    },
    {
      'http.request.method': 'PATCH',
      'server.address': 'project.example.test',
      'url.path': '/rest/v1/vehicles/:id',
    },
    {
      'http.request.method': 'GET',
      'server.address': 'project.example.test',
      'url.path': '/storage/v1/object/sign/vehicles',
    },
  ])

  expect(network).toHaveBeenCalledTimes(6)
  for (const call of network.mock.calls) {
    const names = [...new Request(...call).headers.keys()]
    expect(names).not.toContain('sentry-trace')
    expect(names).not.toContain('baggage')
    expect(names).not.toContain('traceparent')
  }
})
