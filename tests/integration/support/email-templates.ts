import { setTimeout as sleep } from 'node:timers/promises'

import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import type { LocalStack } from './stack.ts'

/** The auth server tries a failed template again every 10 seconds. */
const MAX_WAIT_MS = 60_000
const RETRY_MS = 3_000

/**
 * Waits until the auth server sends the emails of `supabase/templates/`.
 *
 * It reads them when it starts, from the gateway of the stack. When the gateway is not ready yet, the
 * first emails silently use the default templates, whose links do not open the application.
 */
export async function waitForEmailTemplates({
  apiUrl,
  dbUrl,
  mailboxUrl,
  publishableKey,
}: LocalStack): Promise<void> {
  if (!mailboxUrl) return
  const { auth } = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const email = `harness-${crypto.randomUUID()}@example.test`
  const deadline = Date.now() + MAX_WAIT_MS

  async function callMailbox(path: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(new URL(`/api/v1/${path}`, mailboxUrl), init)
    if (!response.ok) throw new Error(`The local mailbox answers ${response.status}`)
    return response
  }

  /** Reads the next email to this address, then deletes it. */
  async function takeHtml(): Promise<string> {
    const query = encodeURIComponent(`to:"${email}"`)
    while (Date.now() < deadline) {
      const { messages } = (await (await callMailbox(`search?query=${query}`)).json()) as {
        messages: { ID: string }[]
      }
      const id = messages[0]?.ID
      if (id) {
        const { HTML } = (await (await callMailbox(`message/${id}`)).json()) as { HTML: string }
        await callMailbox('messages', { method: 'DELETE', body: JSON.stringify({ IDs: [id] }) })
        return HTML
      }
      await sleep(100)
    }
    throw new Error('No email arrived in the local mailbox')
  }

  async function waitFor(template: string, send: () => Promise<{ error: Error | null }>) {
    for (;;) {
      const { error } = await send()
      if (error) throw error
      // Only our templates put the token in the fragment.
      if ((await takeHtml()).includes('#token_hash=')) return
      if (Date.now() + RETRY_MS > deadline) {
        throw new Error(`The auth server does not use supabase/templates/${template}.html`)
      }
      await sleep(RETRY_MS)
    }
  }

  try {
    const { error } = await auth.signUp({ email, password: crypto.randomUUID() })
    if (error) throw error
    if (!(await takeHtml()).includes('#token_hash=')) {
      await sleep(RETRY_MS)
      await waitFor('confirmation', () => auth.resend({ type: 'signup', email }))
    }
    await waitFor('recovery', () => auth.resetPasswordForEmail(email))
  } finally {
    const db = new Client({ connectionString: dbUrl })
    await db.connect()
    try {
      await db.query('delete from auth.users where email = $1', [email])
    } finally {
      await db.end()
    }
  }
}
