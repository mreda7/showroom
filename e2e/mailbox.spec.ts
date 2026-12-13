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
