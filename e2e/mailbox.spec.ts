import { expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

import { test } from './acceptance/support/accounts.ts'
import { takeEmailLink } from './acceptance/support/mailbox.ts'
import { stack } from './acceptance/support/stack.ts'

test('a recovery email arrives in the local mailbox, with a link to this application', async ({
  accounts,
  baseURL,
}) => {
  const { email } = await accounts.register()
  const visitor = createClient(stack.apiUrl, stack.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const page = `${baseURL}/nouveau-mot-de-passe`

  const { error } = await visitor.auth.resetPasswordForEmail(email, { redirectTo: page })
  expect(error).toBeNull()

  // The server replaces an address that is not allowed by the one of `pnpm dev`.
  expect(decodeURIComponent(await takeEmailLink(email))).toContain(page)
})

test('a disposable address receives no email', async ({ accounts }) => {
  const visitor = createClient(stack.apiUrl, stack.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  // This request creates the user and sends an email, even when sign-up asks for no confirmation.
  const ask = (email: string) => visitor.auth.signInWithOtp({ email })
  const refused = accounts.invent('mailinator.com')
  const accepted = accounts.invent()

  expect((await ask(refused.email)).error?.message).toBe('disposable_email_domain')
  expect((await ask(accepted.email)).error).toBeNull()

  // The second email proves that the first one would have arrived.
  await takeEmailLink(accepted.email)
  const query = encodeURIComponent(`to:"${refused.email}"`)
  const response = await fetch(new URL(`/api/v1/search?query=${query}`, stack.mailboxUrl))
  expect(await response.json()).toMatchObject({ messages: [] })
})
