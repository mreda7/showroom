// @vitest-environment node
import { expect, test, vi } from 'vitest'

import { assertLocalUrl, resolveLocalStack } from './stack'

const status = {
  API_URL: 'http://127.0.0.1:54321',
  DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  PUBLISHABLE_KEY: 'sb_publishable_test',
  SECRET_KEY: 'test-secret',
}

test.each([
  'http://127.0.0.1:54321',
  'http://localhost:54321',
  'http://[::1]:54321',
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
])('accepts the local URL %s', (url) => {
  expect(() => assertLocalUrl('NAME', url)).not.toThrow()
})

test.each([
  'https://example.supabase.co',
  'http://localhost.example.com',
  'http://127.0.0.1@example.com',
  'http://192.168.1.10:54321',
  'postgresql://postgres:hunter2@db.example.com:5432/postgres',
  'postgresql://postgres:hunter2@127.0.0.1:54322/postgres?host=db.example.com',
  'not a url',
  '',
])('refuses %s, and names the variable without its value', (url) => {
  expect(() => assertLocalUrl('NAME', url)).toThrow('NAME')
  expect(() => assertLocalUrl('NAME', url)).not.toThrow('hunter2')
})

test('returns the URLs and keys of the running stack', () => {
  expect(resolveLocalStack({}, () => status)).toEqual({
    apiUrl: status.API_URL,
    dbUrl: status.DB_URL,
    publishableKey: status.PUBLISHABLE_KEY,
    secretKey: status.SECRET_KEY,
  })
})

test.each(['SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_DB_URL'])(
  'stops before reading the stack when the shell has a hosted %s',
  (name) => {
    const readStatus = vi.fn(() => status)

    expect(() => resolveLocalStack({ [name]: 'https://example.supabase.co' }, readStatus)).toThrow(
      name,
    )
    expect(readStatus).not.toHaveBeenCalled()
  },
)

test.each(['API_URL', 'DB_URL'])('stops when the stack reports a hosted %s', (name) => {
  expect(() =>
    resolveLocalStack({}, () => ({ ...status, [name]: 'https://example.supabase.co' })),
  ).toThrow(name)
})

test('names a value that the stack does not report', () => {
  expect(() => resolveLocalStack({}, () => ({ ...status, SECRET_KEY: undefined }))).toThrow(
    'SECRET_KEY',
  )
})

test('returns the address of the local mailbox, when it runs', () => {
  const mailbox = { ...status, MAILPIT_URL: 'http://127.0.0.1:54324' }
  expect(resolveLocalStack({}, () => mailbox).mailboxUrl).toBe(mailbox.MAILPIT_URL)
  expect(resolveLocalStack({}, () => status).mailboxUrl).toBeUndefined()
})

test('stops when the stack reports a hosted mailbox', () => {
  const mailbox = { ...status, MAILPIT_URL: 'https://mail.example.com' }
  expect(() => resolveLocalStack({}, () => mailbox)).toThrow('MAILPIT_URL')
})
