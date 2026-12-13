import { test as base } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { deleteMessages } from './mailbox.ts'
import { stack } from './stack.ts'

export interface Account {
  email: string
  password: string
}

export interface Accounts {
  /** An address and a password that no user has yet. */
  invent: (domain?: string) => Account
  /** A user with a confirmed address, created by the administrator. */
  register: () => Promise<Account>
}

/** Gives each test its own accounts, and deletes them at the end, with their emails. */
export const test = base.extend<{ accounts: Accounts }>({
  // Playwright reads the needs of a fixture from this pattern: it must be there, even empty.
  // eslint-disable-next-line no-empty-pattern
  accounts: async ({}, use) => {
    const emails: string[] = []

    const invent = (domain = 'example.test') => {
      const email = `e2e-${crypto.randomUUID()}@${domain}`
      emails.push(email)
      return { email, password: crypto.randomUUID() }
    }

    const register = async () => {
      const account = invent()
      const admin = createClient(stack.apiUrl, stack.secretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
      const { error } = await admin.auth.admin.createUser({ ...account, email_confirm: true })
      if (error) throw error
      return account
    }

    await use({ invent, register })

    const db = new Client({ connectionString: stack.dbUrl })
    await db.connect()
    try {
      // By address: the test does not know the id of a user who signed up in the browser.
      await db.query('delete from auth.users where email = any($1)', [emails])
    } finally {
      await db.end()
    }
    for (const email of emails) await deleteMessages(email)
  },
})
