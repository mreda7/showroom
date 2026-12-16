// @vitest-environment node
import { expect, test } from 'vitest'

import vercel from '../vercel.json' with { type: 'json' }
import { SENTRY_INGEST, SUPABASE_HOSTS } from './environments'

const rule = vercel.headers[0]
const headers = new Map(rule?.headers.map(({ key, value }) => [key, value]))
const csp = new Map(
  headers
    .get('Content-Security-Policy')
    ?.split('; ')
    .map((directive) => {
      const [name = '', ...sources] = directive.split(' ')
      return [name, sources]
    }),
)

test('builds the application into dist', () => {
  expect(vercel).toMatchObject({ buildCommand: 'pnpm build', outputDirectory: 'dist' })
})

test('sends an unknown address to the application, except under assets', () => {
  expect(vercel.rewrites).toEqual([{ source: '/((?!assets/).*)', destination: '/index.html' }])
})

test('one rule covers every address', () => {
  expect(vercel.headers).toHaveLength(1)
  expect(rule?.source).toBe('/(.*)')
})

test('the CSP allows only the sources of the application', () => {
  expect(csp.get('default-src')).toEqual(["'self'"])
  expect(csp.get('script-src')).toEqual(["'self'"])
  expect(csp.get('object-src')).toEqual(["'none'"])
  expect(csp.get('base-uri')).toEqual(["'self'"])
  expect(csp.get('frame-ancestors')).toEqual(["'none'"])
  expect(headers.get('Content-Security-Policy')).not.toContain('unsafe')
})

test('the CSP connects only to the application, the declared projects and the error service', () => {
  const projects = [SUPABASE_HOSTS.preview, SUPABASE_HOSTS.production].filter(Boolean)

  expect(csp.get('connect-src')).toEqual([
    "'self'",
    ...projects.map((host) => `https://${host}`),
    SENTRY_INGEST,
  ])
})

test('the CSP shows images only from the application, previews and the declared projects', () => {
  // `blob:` for the previews of the photos that the browser prepared; never `data:`.
  expect(csp.get('img-src')).toEqual([
    "'self'",
    'blob:',
    `https://${SUPABASE_HOSTS.preview}`,
    `https://${SUPABASE_HOSTS.production}`,
  ])
})

test('the other security headers are set', () => {
  expect(headers.get('Strict-Transport-Security')).toMatch(/^max-age=\d{8}/)
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(headers.get('Referrer-Policy')).toBe('strict-origin')
  expect(headers.get('Permissions-Policy')?.split(', ')).toContain('camera=(self)')
})
