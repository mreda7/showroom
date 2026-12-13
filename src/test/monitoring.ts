import { createTransport } from '@sentry/react'
import { expect, vi } from 'vitest'

import { startMonitoring } from '@/lib/monitoring'
import { FORBIDDEN } from '@/test/personal-data'

export const DSN = 'https://publickey@sentry.example.test/1'

interface Payload {
  type?: string
  transaction?: string
  spans?: { op?: string; data?: Record<string, unknown> }[]
}

/** Serialized envelopes, exactly as the SDK would send them. */
export const sent: string[] = []

const payloads = () => sent.map((body) => JSON.parse(body.split('\n').at(2) ?? '') as Payload)
export const errors = () => payloads().filter(({ type }) => type === undefined)
export const traces = () => payloads().filter(({ type }) => type === 'transaction')

/** Starts the real SDK. Only its last step is replaced: `sent` receives what it would send. */
export function startWithFakeTransport() {
  sent.length = 0
  startMonitoring({
    dsn: DSN,
    environment: 'preview',
    release: 'abc123',
    transport: (options) =>
      createTransport(options, ({ body }) => {
        sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body))
        return Promise.resolve({ statusCode: 200 })
      }),
  })
}

export const waitForTraces = (count: number) =>
  vi.waitFor(() => expect(traces()).toHaveLength(count), { timeout: 4000 })

export function expectNoPersonalData() {
  expect(sent.length).toBeGreaterThan(0)
  for (const value of FORBIDDEN) expect(sent.join('\n')).not.toContain(value)
}
