import {
  addBreadcrumb,
  captureException,
  captureMessage,
  getClient,
  getCurrentScope,
  makeFetchTransport,
  setExtra,
  setTag,
  setUser,
  type Event as SentryEvent,
} from '@sentry/react'
import { act } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError, startMonitoring, traceRoutes } from '@/lib/monitoring'
import { filteredTransport } from '@/lib/monitoring/envelope'
import { routes } from '@/routes'
import { openSession } from '@/test/auth-server'
import {
  DSN,
  errors,
  expectNoPersonalData,
  sent,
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

// Installed once, before the SDK wraps it. Nothing in this file reaches the network.
const network = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', network)

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

const ignoreWindowError = (event: Event) => event.preventDefault()

beforeEach(() => {
  sent.length = 0
  network.mockReset().mockImplementation(() => Promise.resolve(new Response('{}')))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // Tells Vitest that the uncaught errors of this file are expected.
  window.addEventListener('error', ignoreWindowError)
})

afterEach(async () => {
  window.removeEventListener('error', ignoreWindowError)
  await getClient()?.close()
  getCurrentScope().setClient(undefined)
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

test('sends one event for an uncaught error', async () => {
  startWithFakeTransport()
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
  startWithFakeTransport()
  const event = Object.assign(new Event('unhandledrejection'), { reason: new Error('Rejected') })
  window.dispatchEvent(event)
  await settle()

  expect(errors()).toHaveLength(1)
  expect(sent[0]).toContain('Rejected')
})

test('sends one event for a render error', async () => {
  startWithFakeTransport()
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
  startWithFakeTransport()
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
    captureContext: {
      extra: { jwt: JWT, text: PERSONAL_TEXT },
      contexts: { form: { email: EMAIL } },
      fingerprint: [EMAIL],
    },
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
  startWithFakeTransport()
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
  startWithFakeTransport()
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
  // A signed-in user on the home page goes to the application.
  openSession()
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

test('describes a request with the parts that are known only', async () => {
  const send = vi.fn<(envelope: unknown) => Promise<object>>(() => Promise.resolve({}))
  const transport = filteredTransport(() => ({ send, flush: () => Promise.resolve(true) }))({
    url: DSN,
    recordDroppedEvent: () => undefined,
  })
  const ids = { trace_id: '1', span_id: '2', start_timestamp: 1, status: 'ok', op: 'http.client' }
  const known = { 'url.full': 'https://project.example.test/rest/v1/vehicles' }
  const trace: SentryEvent = {
    type: 'transaction',
    spans: [
      { ...ids, data: known },
      { ...ids, data: {} },
    ],
  }

  await transport.send([{ event_id: '1', sent_at: '' }, [[{ type: 'transaction' }, trace]]])
  const sentText = JSON.stringify(send.mock.calls)
  expect(sentText).toContain('"description":"project.example.test/rest/v1/vehicles"')
  expect(sentText).not.toContain('undefined')
})
