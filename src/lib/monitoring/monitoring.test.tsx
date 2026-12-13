import {
  addBreadcrumb,
  captureException,
  captureMessage,
  createTransport,
  getClient,
  getCurrentScope,
  makeFetchTransport,
  setExtra,
  setTag,
  setUser,
} from '@sentry/react'
import { act } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError, startMonitoring, traceRoutes } from '@/lib/monitoring'
import { filteredTransport } from '@/lib/monitoring/envelope'
import { routes } from '@/routes'
import {
  EMAIL,
  FORBIDDEN,
  JWT,
  PERSONAL_TEXT,
  PHONE,
  PLATE,
  RECOVERY_LINKS,
  SIGNED_URL,
} from '@/test/personal-data'

const DSN = 'https://publickey@sentry.example.test/1'
const API = 'https://project.example.test'

// Installed once, before the SDK wraps it. Nothing in this file reaches the network.
const network = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', network)

/** Serialized envelopes, exactly as the SDK would send them. */
let sent: string[]

function start(dsn: string | undefined = DSN) {
  startMonitoring({
    dsn,
    environment: 'preview',
    transport: (options) =>
      createTransport(options, ({ body }) => {
        sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body))
        return Promise.resolve({ statusCode: 200 })
      }),
  })
}

interface Payload {
  type?: string
  transaction?: string
  spans?: { op?: string; data?: Record<string, unknown> }[]
}
const payloads = () =>
  sent.map((body): Payload => JSON.parse(body.split('\n').at(2) ?? '') as Payload)
const errors = () => payloads().filter(({ type }) => type === undefined)
const traces = () => payloads().filter(({ type }) => type === 'transaction')

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
const waitForTraces = (count: number) =>
  vi.waitFor(() => expect(traces()).toHaveLength(count), { timeout: 5000 })

function expectNoPersonalData() {
  expect(sent.length).toBeGreaterThan(0)
  for (const value of FORBIDDEN) expect(sent.join('\n')).not.toContain(value)
}

const ignoreWindowError = (event: Event) => event.preventDefault()

beforeEach(() => {
  sent = []
  network.mockReset().mockImplementation(() => Promise.resolve(new Response('{}')))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // Tells Vitest that the uncaught errors of this file are expected.
  window.addEventListener('error', ignoreWindowError)
})

afterEach(async () => {
  window.removeEventListener('error', ignoreWindowError)
  await getClient()?.close()
  getCurrentScope().clear()
  getCurrentScope().setClient(undefined)
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

test('sends one event for an uncaught error', async () => {
  start()
  const error = new TypeError('Uncaught')
  window.dispatchEvent(new ErrorEvent('error', { error, message: error.message, cancelable: true }))
  await settle()

  expect(errors()).toEqual([
    expect.objectContaining({
      platform: 'javascript',
      level: 'error',
      environment: 'preview',
      exception: { values: [expect.objectContaining({ type: 'TypeError', value: 'Uncaught' })] },
    }),
  ])
})

test('sends one event for an unhandled rejection', async () => {
  start()
  const event = Object.assign(new Event('unhandledrejection'), { reason: new Error('Rejected') })
  window.dispatchEvent(event)
  await settle()

  expect(errors()).toHaveLength(1)
  expect(sent[0]).toContain('Rejected')
})

test('sends one event for a render error', async () => {
  start()
  const Broken = () => {
    throw new Error('Render failed')
  }
  const router = createMemoryRouter([{ path: '/', element: <Broken /> }])
  const root = createRoot(document.createElement('div'), { onUncaughtError: reportError })
  act(() => root.render(<RouterProvider router={router} onError={reportError} />))
  await settle()
  act(() => root.unmount())

  expect(errors()).toHaveLength(1)
  expect(sent[0]).toContain('Render failed')
})

test.each([undefined, '', 'not an address'])('sends nothing with the DSN "%s"', async (dsn) => {
  startMonitoring({ dsn, environment: 'local', transport: makeFetchTransport })
  traceRoutes(createMemoryRouter(routes))
  reportError(new Error('Nobody listens'))
  await settle()

  expect(network).not.toHaveBeenCalled()
})

test('removes personal data from a reported error', async () => {
  window.history.replaceState(null, '', `/vehicules/42?email=${EMAIL}#access_token=opaque-access`)
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(RECOVERY_LINKS[1] ?? '')
  start()
  setUser({ id: '42', email: EMAIL, username: 'Jean Dupont' })
  setExtra('form', { phone: PHONE, plate: PLATE })
  setTag('owner', EMAIL)
  addBreadcrumb({ message: PERSONAL_TEXT, data: { url: SIGNED_URL } })
  console.warn(PERSONAL_TEXT)

  const error = new Error(PERSONAL_TEXT, { cause: new Error(`Caused by ${PERSONAL_TEXT}`) })
  error.name = `Error of ${EMAIL}`
  error.stack = [
    `Error: ${PERSONAL_TEXT}`,
    `    at save (https://app.example.test/assets/index-B3xk9.js?user=${EMAIL}:12:34)`,
    `    at ${EMAIL} (${SIGNED_URL}:1:1)`,
    ...RECOVERY_LINKS.map((link) => `    at open (${link}:1:1)`),
  ].join('\n')
  captureException(error, {
    extra: { jwt: JWT, text: PERSONAL_TEXT },
    contexts: { form: { email: EMAIL } },
    fingerprint: [EMAIL],
    attachments: [{ filename: `${EMAIL}.txt`, data: PERSONAL_TEXT }],
  })
  captureException({ email: EMAIL, phone: PHONE })
  captureException(PERSONAL_TEXT)
  captureMessage(PERSONAL_TEXT)
  await settle()

  expect(errors()).toHaveLength(4)
  expectNoPersonalData()
  expect(errors()[0]).toMatchObject({ request: { url: '/vehicules/:id' } })
  expect(sent[0]).toContain('"filename":"https://app.example.test/assets/index-B3xk9.js"')
  expect(sent[0]).toContain('"lineno":12')
})

test('an error event holds only the allowed fields', async () => {
  start()
  setUser({ id: '42' })
  reportError(new Error('Failed'))
  await settle()

  expect(Object.keys(errors()[0] ?? {}).toSorted()).toEqual(
    [
      'environment',
      'event_id',
      'exception',
      'level',
      'platform',
      'release',
      'request',
      'sdk',
      'timestamp',
    ].toSorted(),
  )
  // Asks the server not to store the address of the sender.
  expect(errors()[0]).toMatchObject({ sdk: { settings: { infer_ip: 'never' } } })
})

const tracedRoutes: RouteObject[] = [...routes, { path: '/garages/:id', element: null }]

test('sends one trace per page load and per route change, named after the route', async () => {
  start()
  const router = createMemoryRouter(tracedRoutes, { initialEntries: ['/garages/42'] })
  traceRoutes(router)
  await waitForTraces(1)

  await router.navigate('/vehicules')
  await waitForTraces(2)
  // Same page: the route does not change.
  await router.navigate('/vehicules?tri=prix')
  await router.navigate(`/inconnu/${EMAIL}`)
  await waitForTraces(3)

  expect(traces().map(({ transaction }) => transaction)).toEqual([
    '/garages/:id',
    '/vehicules',
    '*',
  ])
  expectNoPersonalData()
})

test('a page load that redirects sends one trace, named after the final route', async () => {
  start()
  const router = createMemoryRouter(routes)
  traceRoutes(router)
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<RouterProvider router={router} />))
  await waitForTraces(1)
  await new Promise((resolve) => setTimeout(resolve, 1200))
  act(() => root.unmount())

  expect(traces().map(({ transaction }) => transaction)).toEqual(['/vehicules/nouveau'])
})

test('removes personal data from a trace and adds no header to its requests', async () => {
  window.history.replaceState(null, '', `/garages/42?code=opaque-code&email=${EMAIL}`)
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(RECOVERY_LINKS[2] ?? '')
  start()
  setUser({ email: EMAIL })
  const address = `/garages/42?code=opaque-code&email=${EMAIL}#access_token=opaque-access`
  traceRoutes(createMemoryRouter(tracedRoutes, { initialEntries: [address] }))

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

test('drops what the filter cannot read, and any other kind of item', async () => {
  const send = vi.fn(() => Promise.resolve({}))
  const transport = filteredTransport(() => ({ send, flush: () => Promise.resolve(true) }))({
    url: DSN,
    recordDroppedEvent: () => undefined,
  })
  const unreadable = {
    get exception(): never {
      throw new Error(EMAIL)
    },
  }

  await transport.send([{ event_id: '1', sent_at: '' }, [[{ type: 'event' }, unreadable]]])
  await transport.send([
    { sent_at: '' },
    [[{ type: 'client_report' }, { timestamp: 1, discarded_events: [] }]],
  ])
  expect(send).not.toHaveBeenCalled()
})
