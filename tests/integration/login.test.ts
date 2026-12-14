import { createClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, expect, inject, test } from 'vitest'

import {
  askForRecovery,
  changePassword,
  logIn,
  logOut,
  openRecovery,
  resendConfirmation,
  signUp,
} from '@/lib/account'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { deleteMessages, takeMessage } from './support/mailbox'
import { newTestEmail } from './support/sweep'

// Allowed by `supabase/config.jsonc`: the address of the end-to-end tests.
const ORIGIN = 'http://127.0.0.1:4173'

let db: Client
let actors: TestActors
const emails: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await db.query('delete from auth.users where email = any($1)', [emails])
  for (const email of emails) await deleteMessages(email)
  await actors.cleanup()
  await db.end()
})

/** A browser that shares nothing with the others. `pkce` as in the application. */
function newBrowser() {
  const { apiUrl, publishableKey } = inject('stack')
  return createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, flowType: 'pkce' },
  })
}

function invent() {
  const email = newTestEmail()
  emails.push(email)
  return { email, password: crypto.randomUUID() }
}

async function register() {
  const account = invent()
  const { error } = await actors.admin.auth.admin.createUser({ ...account, email_confirm: true })
  expect(error).toBeNull()
  return account
}

async function signUpOnly() {
  const account = invent()
  await signUp(newBrowser(), { ...account, garageName: 'Garage Test' }, ORIGIN)
  return account
}

async function takeRecoveryLink(email: string) {
  const { subject, html } = await takeMessage(email)
  const url = new URL(/href="([^"]+)"/.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? '')
  const values = new URLSearchParams(url.hash.slice(1))
  return {
    subject,
    html,
    page: `${url.origin}${url.pathname}${url.search}`,
    type: values.get('type'),
    token: values.get('token_hash') ?? '',
  }
}

async function readUserId(browser: ReturnType<typeof newBrowser>) {
  return (await browser.auth.getSession()).data.session?.user.id ?? ''
}

async function recover(email: string) {
  await askForRecovery(newBrowser(), email, ORIGIN)
  const { token } = await takeRecoveryLink(email)
  const browser = newBrowser()
  expect(await openRecovery(browser, token)).toEqual({ result: 'accepted' })
  return browser
}

test('known, unknown and unconfirmed addresses get the same answers', async () => {
  const confirmed = await register()
  const pending = await signUpOnly()
  const unknown = invent()

  for (const { email } of [confirmed, unknown]) {
    const wrong = { email, password: crypto.randomUUID() }
    expect(await logIn(newBrowser(), wrong)).toEqual({ result: 'login_refused' })
  }
  // Even with the right password.
  expect(await logIn(newBrowser(), pending)).toEqual({ result: 'login_refused' })

  for (const { email } of [confirmed, unknown, pending]) {
    const asked = [1, 2].map(() => askForRecovery(newBrowser(), email, ORIGIN))
    expect(await Promise.all(asked)).toEqual([{ result: 'accepted' }, { result: 'accepted' }])
    expect(await resendConfirmation(newBrowser(), email, ORIGIN)).toEqual({ result: 'accepted' })
  }
})

test('the recovery link works in another browser, once', async () => {
  const { email } = await register()
  await askForRecovery(newBrowser(), email, ORIGIN)
  const { subject, html, page, type, token } = await takeRecoveryLink(email)
  expect(subject).toBe('Choisissez un nouveau mot de passe')
  expect(html).toContain('ShowroomFlash')
  expect(html).not.toContain('{{')
  expect(page).toBe(`${ORIGIN}/nouveau-mot-de-passe`)
  expect(type).toBe('recovery')

  const browser = newBrowser()
  expect(await openRecovery(browser, token)).toEqual({ result: 'accepted' })
  expect((await browser.auth.getSession()).data.session).not.toBeNull()
  expect(await openRecovery(newBrowser(), token)).toEqual({ result: 'invalid_link' })
})

test('a new password closes the other sessions, and replaces the old one', async () => {
  const account = await register()
  const older = newBrowser()
  expect(await logIn(older, account)).toEqual({ result: 'accepted' })

  const browser = await recover(account.email)
  const userId = await readUserId(browser)
  expect(await changePassword(browser, account.password, userId)).toEqual({
    result: 'same_password',
  })
  expect(await changePassword(browser, '123456789', userId)).toEqual({ result: 'weak_password' })
  const password = crypto.randomUUID()
  expect(await changePassword(browser, password, userId)).toEqual({ result: 'accepted' })

  expect((await older.auth.refreshSession()).error?.code).toBe('refresh_token_not_found')
  expect((await browser.auth.refreshSession()).error).toBeNull()
  expect(await logIn(newBrowser(), account)).toEqual({ result: 'login_refused' })
  expect(await logIn(newBrowser(), { ...account, password })).toEqual({ result: 'accepted' })
})

test('the server closes the other sessions by itself, without the second call', async () => {
  const account = await register()
  const older = newBrowser()
  await logIn(older, account)
  const browser = await recover(account.email)

  const { error } = await browser.auth.updateUser({ password: crypto.randomUUID() })
  expect(error).toBeNull()
  expect((await older.auth.refreshSession()).error?.code).toBe('refresh_token_not_found')
})

test('a recovery never changes the password of another account', async () => {
  const account = await register()
  const browser = newBrowser()
  await logIn(browser, account)

  expect(await changePassword(browser, crypto.randomUUID(), crypto.randomUUID())).toEqual({
    result: 'unexpected',
    detail: 'another session',
  })
  expect(await logIn(newBrowser(), account)).toEqual({ result: 'accepted' })
})

test('a recovery that is more than a day old needs another link', async () => {
  const { email } = await register()
  const browser = await recover(email)
  await db.query(
    `update auth.sessions set created_at = now() - interval '25 hours'
    where user_id = (select id from auth.users where email = $1)`,
    [email],
  )

  const userId = await readUserId(browser)
  expect(await changePassword(browser, crypto.randomUUID(), userId)).toEqual({
    result: 'invalid_link',
  })
})

test('logging out closes this session only', async () => {
  const account = await register()
  const [here, elsewhere] = [newBrowser(), newBrowser()]
  for (const browser of [here, elsewhere]) await logIn(browser, account)
  const refreshToken = (await here.auth.getSession()).data.session?.refresh_token ?? ''

  await logOut(here)
  expect((await here.auth.getSession()).data.session).toBeNull()
  const { error } = await newBrowser().auth.refreshSession({ refresh_token: refreshToken })
  expect(error?.code).toBe('refresh_token_not_found')
  expect((await elsewhere.auth.refreshSession()).error).toBeNull()
})

test.each(['malformed', 'pkce_malformed'])('the token %s is not a valid link', async (token) => {
  expect(await openRecovery(newBrowser(), token)).toEqual({ result: 'invalid_link' })
})
