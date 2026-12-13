// @vitest-environment node
import { fileURLToPath } from 'node:url'

import { resolveConfig } from 'vite'
import { afterEach, expect, test, vi } from 'vitest'

import { findEnvironmentProblems, SUPABASE_HOSTS } from './environments'

const root = fileURLToPath(new URL('..', import.meta.url))

const hosts = { preview: 'preview-ref.supabase.co', production: 'production-ref.supabase.co' }
const envOf = (environment: keyof typeof hosts) => ({
  VITE_APP_ENV: environment,
  VITE_SUPABASE_URL: `https://${hosts[environment]}`,
  VITE_SENTRY_DSN: 'https://publickey@o1.ingest.de.sentry.io/1',
})

afterEach(() => {
  vi.unstubAllEnvs()
})

test.each(['preview', 'production'] as const)(
  'accepts a %s build with its own project',
  (environment) => {
    expect(findEnvironmentProblems(envOf(environment), environment, hosts)).toEqual([])
    expect(findEnvironmentProblems(envOf(environment), undefined, hosts)).toEqual([])
  },
)

test.each([
  ['preview', 'production'],
  ['production', 'preview'],
] as const)('refuses a %s build with the %s project, without its address', (environment, other) => {
  const env = { ...envOf(environment), VITE_SUPABASE_URL: `https://${hosts[other]}` }

  expect(findEnvironmentProblems(env, environment, hosts)).toEqual([
    `VITE_SUPABASE_URL is not the ${environment} project of tooling/environments.ts`,
  ])
})

test.each([
  ['missing', undefined],
  ['empty', ''],
  ['not an address', 'private-value'],
  ['not HTTPS', `http://${hosts.preview}`],
  ['a longer host', `https://${hosts.preview}.attacker.example`],
  ['a user name', `https://${hosts.preview}@attacker.example`],
])('refuses a preview build whose Supabase address is %s', (_case, url) => {
  const problems = findEnvironmentProblems(
    { ...envOf('preview'), VITE_SUPABASE_URL: url },
    'preview',
    hosts,
  )

  expect(problems).toEqual([
    'VITE_SUPABASE_URL is not the preview project of tooling/environments.ts',
  ])
})

test('refuses a deployed build while its project is not declared', () => {
  expect(
    findEnvironmentProblems(envOf('preview'), 'preview', { preview: '', production: '' }),
  ).toEqual(['The preview project is not declared in tooling/environments.ts'])
})

test.each(['local', '', undefined, 'production'])(
  'refuses the environment "%s" on a Vercel preview',
  (environment) => {
    const env = { ...envOf('production'), VITE_APP_ENV: environment }

    expect(findEnvironmentProblems(env, 'preview', hosts)).toContain(
      'VITE_APP_ENV is not preview, the Vercel environment of this build',
    )
  },
)

test('refuses an error service that the CSP would block, without its address', () => {
  const env = { ...envOf('preview'), VITE_SENTRY_DSN: 'https://publickey@o1.ingest.us.sentry.io/1' }

  expect(findEnvironmentProblems(env, 'preview', hosts)).toEqual([
    'VITE_SENTRY_DSN is not an address of the EU region of Sentry',
  ])
})

test.each([undefined, '', 'local'])('leaves a local build alone ("%s")', (environment) => {
  const env = { VITE_APP_ENV: environment, VITE_SUPABASE_URL: 'http://127.0.0.1:54321' }

  expect(findEnvironmentProblems(env, undefined, hosts)).toEqual([])
})

test('the declared projects are two different hosted projects', () => {
  const declared = Object.values(SUPABASE_HOSTS).filter(Boolean)

  for (const host of declared) expect(host).toMatch(/^[a-z]{20}\.supabase\.co$/)
  expect(new Set(declared).size).toBe(declared.length)
})

test('stops the build of the application', async () => {
  vi.stubEnv('VITE_APP_ENV', 'preview')
  vi.stubEnv('VITE_SUPABASE_URL', 'https://other-project.example.test')

  const error: unknown = await resolveConfig({ root }, 'build').catch((reason: unknown) => reason)

  expect(String(error)).toContain('tooling/environments.ts')
  expect(String(error)).not.toContain('other-project')
})
