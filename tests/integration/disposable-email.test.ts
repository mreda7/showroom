import type { User } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { newTestEmail } from './support/sweep'

const REFUSAL = { error: { http_code: 400, message: 'disposable_email_domain' } }

let db: Client
let actors: TestActors

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await actors.cleanup()
  await db.end()
})

async function countUsers(email: string): Promise<{ users: number; profiles: number }> {
  const { rows } = await db.query<{ users: number; profiles: number }>(
    `select count(*)::int as users, count(profiles.id)::int as profiles
    from auth.users left join public.garage_profiles as profiles on user_id = users.id
    where users.email = lower($1)`,
    [email],
  )
  if (!rows[0]) throw new Error('The count is missing')
  return rows[0]
}

async function readUser(id: string): Promise<User> {
  const { data, error } = await actors.admin.auth.admin.getUserById(id)
  if (error) throw error
  return data.user
}

describe('sign-up', () => {
  /** Also removes the user, when one was created. */
  async function signUp(email: string) {
    const { data, error } = await actors.anonymous.auth.signUp({
      email,
      password: crypto.randomUUID(),
    })
    const counts = await countUsers(email)
    if (data.user) await actors.admin.auth.admin.deleteUser(data.user.id)
    return { error, counts }
  }

  test.each(['mailinator.com', 'MAILINATOR.com', 'sub.mailinator.com'])(
    '%s is refused with the fixed key, and leaves no user and no profile',
    async (domain) => {
      const { error, counts } = await signUp(newTestEmail(domain))

      expect(error).toMatchObject({ status: 400, message: 'disposable_email_domain' })
      expect(counts).toEqual({ users: 0, profiles: 0 })
    },
  )

  test.each(['example.test', 'look-alike-mailinator.com'])('%s is accepted', async (domain) => {
    const { error, counts } = await signUp(newTestEmail(domain))

    expect(error).toBeNull()
    expect(counts).toEqual({ users: 1, profiles: 1 })
  })

  test.each(['mailinator.com.', 'mailinator', ''])(
    'the malformed domain "%s" creates no user',
    async (domain) => {
      const { error, counts } = await signUp(newTestEmail(domain))

      expect(error).not.toBeNull()
      expect(counts).toEqual({ users: 0, profiles: 0 })
    },
  )

  test('an internal error of the hook creates no user', async () => {
    const email = newTestEmail()

    await rollBackAfter(db, async () => {
      // The hook waits for this lock until the auth server gives up.
      await db.query('lock table private.disposable_email_domains in access exclusive mode')
      const { error } = await signUp(email)
      expect(error).not.toBeNull()
      expect(error?.message).not.toContain(email)
    })

    expect(await countUsers(email)).toEqual({ users: 0, profiles: 0 })
  })
})

describe('answer of the hook', () => {
  async function callHook(event: object): Promise<unknown> {
    const { rows } = await db.query<{ answer: unknown }>(
      'select public.refuse_disposable_email($1) as answer',
      [event],
    )
    return rows[0]?.answer
  }

  test.each([
    'user@mailinator.com',
    'user@MAILINATOR.com',
    'user@mailinator.com.',
    'user@sub.mailinator.com',
    'user@a.b.Mailinator.COM.',
    '"a@example.test"@mailinator.com',
  ])('refuses %s', async (email) => {
    expect(await callHook({ user: { email } })).toEqual(REFUSAL)
  })

  test.each([
    'user@example.test',
    'user@look-alike-mailinator.com',
    'user@mailinator.com.example.test',
    'mailinator.com@example.test',
    '"a@mailinator.com"@example.test',
    'user@gmail.com',
    'user@hotmail.fr',
    'user@icloud.com',
    'user@privaterelay.appleid.com',
    'user@laposte.net',
    'user@orange.fr',
    'user@sfr.fr',
    'user@free.fr',
  ])('accepts %s', async (email) => {
    expect(await callHook({ user: { email } })).toEqual({})
  })

  test.each<[string, object]>([
    ['an empty event', {}],
    ['a user without address', { user: {} }],
    ['a null address', { user: { email: null } }],
    ['an empty address', { user: { email: '' } }],
    ['an address without @', { user: { email: 'example.test' } }],
    ['an address without name', { user: { email: '@example.test' } }],
    ['an address without domain', { user: { email: 'user@' } }],
    ['a domain without dot', { user: { email: 'user@example' } }],
    ['an empty label', { user: { email: 'user@example..test' } }],
    ['a space after the domain', { user: { email: 'user@mailinator.com ' } }],
    ['a line break after the domain', { user: { email: 'user@mailinator.com\n' } }],
    ['a full-width letter', { user: { email: 'user@\uff4dailinator.com' } }],
  ])('refuses %s', async (_, event) => {
    expect(await callHook(event)).toEqual(REFUSAL)
  })
})

describe('email change', () => {
  test.each(['mailinator.com', 'MAILINATOR.com', 'sub.mailinator.com'])(
    'a signed-in user cannot move to %s',
    async (domain) => {
      const before = await readUser(actors.userA.id)
      const email = newTestEmail(domain)
      const { error } = await actors.userA.client.auth.updateUser({ email })
      const after = await readUser(actors.userA.id)

      expect(error).not.toBeNull()
      expect(error?.message).not.toContain(email)
      expect(after.email).toBe(before.email)
      expect(after.new_email).toBe(before.new_email)
    },
  )

  test('a signed-in user can move to another domain', async () => {
    const email = newTestEmail()
    const { error } = await actors.userB.client.auth.updateUser({ email })
    const { email: current, new_email: pending } = await readUser(actors.userB.id)

    expect(error).toBeNull()
    // Pending while the project asks for a confirmation.
    expect([current, pending]).toContain(email)
  })

  test.each(['email', 'email_change'])('the column %s refuses a listed domain', async (column) => {
    await rollBackAfter(db, async () => {
      const update = db.query(`update auth.users set ${column} = $1 where id = $2`, [
        'user@mailinator.com',
        actors.userA.id,
      ])
      await expect(update).rejects.toMatchObject({ message: 'disposable_email_domain' })
    })
  })

  test('an account whose domain is listed later still works, and can leave it', async () => {
    await rollBackAfter(db, async () => {
      const update = (assignments: string, ...values: string[]) =>
        db.query(`update auth.users set ${assignments} where id = $1`, [actors.userA.id, ...values])
      await update('email = $2', 'user@example.test')
      await db.query(`insert into private.disposable_email_domains values ('example.test')`)

      await update('last_sign_in_at = now(), email = email')
      await update('email_change = $2', 'user@example.com')
      await update(`email = email_change, email_change = ''`)
      await expect(update('email = $2', 'user@example.test')).rejects.toMatchObject({
        message: 'disposable_email_domain',
      })
    })
  })

  test('a user can be soft deleted: the server replaces the address by a hash', async () => {
    const { data, error } = await actors.admin.auth.admin.createUser({ email: newTestEmail() })
    if (error) throw error
    const { id } = data.user
    try {
      expect((await actors.admin.auth.admin.deleteUser(id, true)).error).toBeNull()
    } finally {
      await actors.admin.auth.admin.deleteUser(id)
    }
  })
})

describe('access of the client', () => {
  test.each(['the visitor', 'a signed-in user', 'the administrator'])(
    '%s cannot call the functions nor read the list',
    async (name) => {
      const client = {
        'the visitor': actors.anonymous,
        'a signed-in user': actors.userA.client,
        'the administrator': actors.admin,
      }[name]
      if (!client) throw new Error(`Unknown client: ${name}`)

      const hook = await client.rpc('refuse_disposable_email', {
        event: { user: { email: 'user@example.test' } },
      })
      expect(hook).toMatchObject({ data: null, error: { code: '42501' } })

      // PGRST106: the schema is not exposed.
      const hidden = client.schema('private')
      const answers = [
        await hidden.from('disposable_email_domains').select(),
        await hidden.rpc('is_disposable_email', { email: 'user@example.test' }),
        await hidden.rpc('refuse_disposable_email_change'),
      ]
      for (const answer of answers) {
        expect(answer).toMatchObject({ data: null, error: { code: 'PGRST106' } })
      }
    },
  )

  test('only the auth server has the privileges', async () => {
    const { rows } = await db.query(`
      select role,
        has_schema_privilege(role, 'private', 'usage') as on_schema,
        has_table_privilege(role, 'private.disposable_email_domains', 'select') as can_read,
        has_table_privilege(role, 'private.disposable_email_domains',
          'insert, update, delete, truncate, references, trigger, maintain') as can_write,
        has_function_privilege(role, 'public.refuse_disposable_email(jsonb)', 'execute') as on_hook,
        has_function_privilege(role, 'private.is_disposable_email(text)', 'execute') as on_rule
      from unnest(array['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) as role
      order by role
    `)
    const none = {
      on_schema: false,
      can_read: false,
      can_write: false,
      on_hook: false,
      on_rule: false,
    }

    expect(rows).toEqual([
      { role: 'anon', ...none },
      { role: 'authenticated', ...none },
      { role: 'service_role', ...none },
      {
        role: 'supabase_auth_admin',
        on_schema: true,
        can_read: true,
        can_write: false,
        on_hook: true,
        on_rule: true,
      },
    ])
  })

  test('the list has row level security', async () => {
    const { rows } = await db.query(
      `select relrowsecurity from pg_class where oid = 'private.disposable_email_domains'::regclass`,
    )
    expect(rows).toEqual([{ relrowsecurity: true }])
  })
})
