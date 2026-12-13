// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { resolveConfig } from 'vite'
import { afterEach, expect, test, vi } from 'vitest'

import { ALLOWED_CLIENT_VARIABLES, findClientEnvProblems } from './client-env'

const root = fileURLToPath(new URL('..', import.meta.url))

// Built at run time, so that the secret scan never sees a key in this file.
const secretKey = ['sb', 'secret', 'abcdefgh'].join('_')
const legacyKey = (role: string) =>
  [{ alg: 'HS256' }, { role }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .concat('signature')
    .join('.')

afterEach(() => {
  vi.unstubAllEnvs()
})

test('accepts the allowed variables and the ones Vite defines itself', () => {
  expect(
    findClientEnvProblems({
      BASE_URL: '/',
      MODE: 'production',
      DEV: false,
      PROD: true,
      VITE_SUPABASE_URL: 'https://example.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefgh',
    }),
  ).toEqual([])
})

test('names a variable outside the allow-list, never its value', () => {
  const problems = findClientEnvProblems({ VITE_OTHER: 'private-value' })

  expect(problems).toHaveLength(1)
  expect(problems[0]).toContain('VITE_OTHER')
  expect(problems[0]).not.toContain('private-value')
})

test.each([
  ['a secret key', secretKey],
  ['a secret key inside a longer value', `https://example.test/?apikey=${secretKey}`],
  ['a service_role key', legacyKey('service_role')],
])('rejects %s in an allowed variable, without its value', (_case, value) => {
  const problems = findClientEnvProblems({ VITE_SUPABASE_PUBLISHABLE_KEY: value })

  expect(problems).toHaveLength(1)
  expect(problems[0]).toContain('VITE_SUPABASE_PUBLISHABLE_KEY')
  expect(problems[0]).not.toContain(value)
})

test('accepts a legacy anon key, which is public', () => {
  expect(findClientEnvProblems({ VITE_SUPABASE_PUBLISHABLE_KEY: legacyKey('anon') })).toEqual([])
})

test('stops the build of the application', async () => {
  vi.stubEnv('VITE_OTHER', 'private-value')

  const error: unknown = await resolveConfig({ root }, 'build').catch((reason: unknown) => reason)

  expect(String(error)).toContain('VITE_OTHER')
  expect(String(error)).not.toContain('private-value')
})

test('keeps the variables that Vercel adds by itself out of the bundle', async () => {
  vi.stubEnv('VITE_VERCEL_GIT_COMMIT_AUTHOR_NAME', 'private-value')

  const { env } = await resolveConfig({ root }, 'build')

  expect(env).not.toHaveProperty('VITE_VERCEL_GIT_COMMIT_AUTHOR_NAME')
})

test('.env.example lists exactly the allowed client variables, without a value', () => {
  const lines = readFileSync(`${root}/.env.example`, 'utf8').split('\n')

  expect(lines.filter((line) => line.startsWith('VITE_'))).toEqual(
    ALLOWED_CLIENT_VARIABLES.map((name) => `${name}=`),
  )
})

test('allows exactly the four public client variables', () => {
  expect(ALLOWED_CLIENT_VARIABLES).toEqual([
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_SENTRY_DSN',
    'VITE_APP_ENV',
  ])
})

test('accepts the error reporting address and the environment name', () => {
  expect(
    findClientEnvProblems({
      VITE_SENTRY_DSN: 'https://publickey@sentry.example.test/1',
      VITE_APP_ENV: 'preview',
    }),
  ).toEqual([])
})

test.each(['VITE_SENTRY_DSN', 'VITE_APP_ENV'])('rejects a secret key in %s', (name) => {
  for (const value of [secretKey, legacyKey('service_role')]) {
    const problems = findClientEnvProblems({ [name]: value })

    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(name)
    expect(problems[0]).not.toContain(value)
  }
})

test.each(['VITE_SENTRY_AUTH_TOKEN', 'VITE_APP_ENV_SECRET'])(
  'still refuses %s, which only looks like an allowed name',
  (name) => {
    expect(findClientEnvProblems({ [name]: 'private-value' })).toEqual([
      `${name} is not in the allow-list of tooling/client-env.ts`,
    ])
  },
)

test('refuses a DSN that holds a password, without its value', () => {
  const problems = findClientEnvProblems({
    VITE_SENTRY_DSN: 'https://publickey:private-value@sentry.example.test/1',
  })

  expect(problems).toEqual(['VITE_SENTRY_DSN holds a password'])
})

test.each(['local', 'preview', 'production', ''])('accepts the environment "%s"', (value) => {
  expect(findClientEnvProblems({ VITE_APP_ENV: value })).toEqual([])
})

test('refuses an unknown environment, without its value', () => {
  expect(findClientEnvProblems({ VITE_APP_ENV: 'private-value' })).toEqual([
    'VITE_APP_ENV is not local, preview or production',
  ])
})
