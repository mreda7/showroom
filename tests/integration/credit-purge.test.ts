import type { User } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'
import { deleteMessages } from './support/mailbox'
import { newTestEmail } from './support/sweep'

let db: Client
let actors: TestActors
const createdIds: string[] = []
const emails: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  for (const id of createdIds) await actors.admin.auth.admin.deleteUser(id)
  for (const email of emails) await deleteMessages(email)
  await actors.cleanup()
  await db.end()
})

/** Creates a confirmed user through the auth server. Deleted after the file. */
async function createUser(email: string, confirmed = true): Promise<User> {
  emails.push(email)
  const { data, error } = await actors.admin.auth.admin.createUser({
    email,
    password: crypto.randomUUID(),
    email_confirm: confirmed,
  })
  if (error) throw error
  createdIds.push(data.user.id)
  return data.user
}

const purge = () => db.query('select public.purge_credit_data()')

/** Adds a claim of a random hash, created `age` ago (a Postgres interval). Returns its hash. */
async function insertClaim(age: string): Promise<string> {
  const hash = crypto.randomUUID()
  await db.query(
    `insert into public.trial_claims (email_hash, created_at) values ($1, now() - $2::interval)`,
    [hash, age],
  )
  return hash
}

/** Adds a ledger entry created `age` ago, of the given user or of nobody. Returns its id. */
async function insertEntry(age: string, userId: string | null = null): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference, created_at)
    values ($1, 1, 'purchase', 'grant', $2, now() - $3::interval)
    returning id`,
    [userId, `test:${crypto.randomUUID()}`, age],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No entry was inserted')
  return id
}

async function claimExists(hash: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from public.trial_claims where email_hash = $1', [hash])
  return rows.length === 1
}

async function entryExists(id: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from public.credit_ledger where id = $1', [id])
  return rows.length === 1
}

async function counts(): Promise<{ claims: number; entries: number }> {
  const { rows } = await db.query<{ claims: number; entries: number }>(
    `select (select count(*)::int from public.trial_claims) as claims,
      (select count(*)::int from public.credit_ledger) as entries`,
  )
  const row = rows[0]
  if (!row) throw new Error('No count')
  return row
}

describe('trial claims', () => {
  test('a claim older than 3 years is deleted, one of 3 years minus a day stays', async () => {
    await rollBackAfter(db, async () => {
      const old = await insertClaim('3 years 1 day')
      const recent = await insertClaim('3 years - 1 day')

      await purge()

      expect(await claimExists(old)).toBe(false)
      expect(await claimExists(recent)).toBe(true)
    })
  })

  test('an email whose claim was purged gets a trial again', async () => {
    const email = newTestEmail()
    const first = await createUser(email)
    const deleted = await actors.admin.auth.admin.deleteUser(first.id)
    expect(deleted.error).toBeNull()
    const claim = await db.query(
      `update public.trial_claims set created_at = now() - interval '3 years 1 day'
      where email_hash = encode(sha256(convert_to(public.canonical_email($1), 'UTF8')), 'hex')`,
      [email],
    )
    expect(claim.rowCount).toBe(1)

    await purge()
    const second = await createUser(email, false)
    const confirmed = await actors.admin.auth.admin.updateUserById(second.id, {
      email_confirm: true,
    })
    expect(confirmed.error).toBeNull()

    const { rows } = await db.query(
      'select amount, source, reason from public.credit_ledger where user_id = $1',
      [second.id],
    )
    expect(rows).toEqual([{ amount: 1, source: 'trial', reason: 'grant' }])
  })
})

describe('credit history', () => {
  test('an anonymous entry older than 10 years is deleted, one of 10 years minus a day stays', async () => {
    await rollBackAfter(db, async () => {
      const old = await insertEntry('10 years 1 day')
      const recent = await insertEntry('10 years - 1 day')

      await purge()

      expect(await entryExists(old)).toBe(false)
      expect(await entryExists(recent)).toBe(true)
    })
  })

  test('an entry of an existing user is never deleted, whatever its age', async () => {
    const user = await createUser(newTestEmail())
    await rollBackAfter(db, async () => {
      const ancient = await insertEntry('50 years', user.id)

      await purge()

      expect(await entryExists(ancient)).toBe(true)
    })
  })
})

describe('the purge', () => {
  test('a second run deletes nothing more and does not fail', async () => {
    await rollBackAfter(db, async () => {
      await insertClaim('4 years')
      await insertEntry('11 years')
      await purge()
      const after = await counts()

      await expect(purge()).resolves.toBeDefined()

      expect(await counts()).toEqual(after)
    })
  })

  test.each([
    ['delete', 'delete from public.credit_ledger where id = $1'],
    ['update', 'update public.credit_ledger set amount = 2 where id = $1'],
  ])('a direct %s of an old anonymous entry is still refused', async (_, sql) => {
    await expect(
      rollBackAfter(db, async () => {
        const old = await insertEntry('11 years')
        await db.query(sql, [old])
      }),
    ).rejects.toMatchObject({ message: 'append_only' })
  })

  test('a direct delete after the purge, in the same transaction, is still refused', async () => {
    await expect(
      rollBackAfter(db, async () => {
        const old = await insertEntry('11 years')
        await purge()
        const kept = await insertEntry('11 years')
        expect(await entryExists(old)).toBe(false)
        await db.query('delete from public.credit_ledger where id = $1', [kept])
      }),
    ).rejects.toMatchObject({ message: 'append_only' })
  })

  test('clients cannot call it', async () => {
    const visitor = await actors.anonymous.rpc('purge_credit_data')
    const user = await actors.userA.client.rpc('purge_credit_data')
    const { rows } = await db.query(
      `select role, has_function_privilege(role, 'public.purge_credit_data()', 'execute') as purge
      from unnest(array['public', 'anon', 'authenticated']) as role`,
    )

    expect(visitor.error?.code).toBe('42501')
    expect(user.error?.code).toBe('42501')
    expect(rows).toEqual([
      { role: 'public', purge: false },
      { role: 'anon', purge: false },
      { role: 'authenticated', purge: false },
    ])
  })

  test('runs once a day, in SQL, and leaves no unsafe object', async () => {
    const { rows } = await db.query(
      `select schedule, command, active from cron.job where jobname = 'purge-credit-data'`,
    )

    expect(rows).toEqual([
      { schedule: '23 3 * * *', command: 'select public.purge_credit_data()', active: true },
    ])
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})
