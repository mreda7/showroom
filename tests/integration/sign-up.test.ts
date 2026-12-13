import { createClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, expect, inject, test } from 'vitest'

import { confirmEmail, resendConfirmation, signUp } from '@/lib/account'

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

function newAccount() {
  const email = newTestEmail()
  emails.push(email)
  return { garageName: 'Garage Test', email, password: crypto.randomUUID() }
}

function readToken(html: string): string {
  const link = /href="([^"]+)"/.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? ''
  const url = new URL(link)
  const values = new URLSearchParams(url.hash.slice(1))
  expect(`${url.origin}${url.pathname}${url.search}`).toBe(`${ORIGIN}/confirmation`)
  expect(values.get('type')).toBe('email')
  return values.get('token_hash') ?? ''
}

async function takeToken(email: string): Promise<string> {
  return readToken((await takeMessage(email)).html)
}

const canLogIn = async (email: string, password: string) =>
  (await newBrowser().auth.signInWithPassword({ email, password })).error === null

test('new, pending and confirmed addresses get the same answers', async () => {
  const pending = newAccount()
  await signUp(newBrowser(), pending, ORIGIN)
  const confirmed = newAccount()
  const { error } = await actors.admin.auth.admin.createUser({
    email: confirmed.email,
    password: confirmed.password,
    email_confirm: true,
  })
  expect(error).toBeNull()

  for (const account of [newAccount(), pending, confirmed]) {
    const browser = newBrowser()
    const again = { ...account, password: crypto.randomUUID() }
    expect(await signUp(browser, again, ORIGIN)).toEqual({ result: 'accepted' })
    expect((await browser.auth.getSession()).data.session).toBeNull()
  }
  for (const { email } of [newAccount(), pending, confirmed]) {
    for (let time = 0; time < 2; time += 1) {
      expect(await resendConfirmation(newBrowser(), email, ORIGIN)).toEqual({ result: 'accepted' })
    }
  }
})

test('the email confirms the account in another browser, once, without a session', async () => {
  const account = newAccount()
  await signUp(newBrowser(), account, ORIGIN)
  const { subject, html } = await takeMessage(account.email)
  expect(subject).toBe('Confirmez votre adresse email')
  expect(html).toContain('ShowroomFlash')
  expect(html).not.toContain(account.garageName)
  expect(html).not.toContain('{{')
  const token = readToken(html)
  expect(await canLogIn(account.email, account.password)).toBe(false)

  const browser = newBrowser()
  expect(await confirmEmail(browser, token)).toEqual({ result: 'accepted' })
  expect((await browser.auth.getSession()).data.session).toBeNull()
  const { rows } = await db.query(
    `select email_confirmed_at is not null as confirmed, count(sessions.id)::int as sessions
    from auth.users left join auth.sessions on user_id = users.id
    where email = $1 group by users.id`,
    [account.email],
  )
  expect(rows).toEqual([{ confirmed: true, sessions: 0 }])

  expect(await confirmEmail(newBrowser(), token)).toEqual({ result: 'invalid_link' })
  expect(await canLogIn(account.email, account.password)).toBe(true)
})

test('the link of a resent email works', async () => {
  const account = newAccount()
  await signUp(newBrowser(), account, ORIGIN)
  await takeToken(account.email)
  // The local server refuses two emails to one address within a second.
  await db.query(
    `update auth.users set confirmation_sent_at = now() - interval '1 hour' where email = $1`,
    [account.email],
  )

  await resendConfirmation(newBrowser(), account.email, ORIGIN)
  expect(await confirmEmail(newBrowser(), await takeToken(account.email))).toEqual({
    result: 'accepted',
  })
})

test.each(['malformed', 'pkce_malformed', 'a'.repeat(56)])(
  'the token %s is not a valid link',
  async (token) => {
    expect(await confirmEmail(newBrowser(), token)).toEqual({ result: 'invalid_link' })
  },
)

test('after two sign-ups with one address, the server keeps the first password', async () => {
  const stranger = newAccount()
  const owner = { ...stranger, password: crypto.randomUUID() }
  await signUp(newBrowser(), stranger, ORIGIN)
  await takeToken(stranger.email)
  await db.query(
    `update auth.users set confirmation_sent_at = now() - interval '1 hour' where email = $1`,
    [stranger.email],
  )

  await signUp(newBrowser(), owner, ORIGIN)
  const browser = newBrowser()
  expect(await confirmEmail(browser, await takeToken(owner.email))).toEqual({ result: 'accepted' })
  expect((await browser.auth.getSession()).data.session).toBeNull()

  // The owner takes the account back with a password recovery.
  expect(await canLogIn(owner.email, stranger.password)).toBe(true)
  expect(await canLogIn(owner.email, owner.password)).toBe(false)
})

test('a disposable address and a weak password are refused', async () => {
  const disposable = { ...newAccount(), email: newTestEmail('mailinator.com') }
  expect(await signUp(newBrowser(), disposable, ORIGIN)).toEqual({ result: 'disposable_email' })
  expect(await signUp(newBrowser(), { ...newAccount(), password: '123456789' }, ORIGIN)).toEqual({
    result: 'weak_password',
  })
})
