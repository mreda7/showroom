import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { User } from '@supabase/supabase-js'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { deleteMessages } from './support/mailbox'
import { newTestEmail } from './support/sweep'

interface Entry {
  id: string
  user_id: string | null
  amount: number
  source: string
  reason: string
  expires_at: string | null
  reference: string
  vehicle_id: string | null
  created_at: string
}

interface Balance {
  user_id: string
  balance: number
  subscription: number
  trial: number
  purchase: number
}

/** Marks the backfill in the migration, so that a test can run it again alone. */
const BACKFILL_MARKER = '-- Backfill: the users verified before the trigger.'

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

/** Creates a user through the auth server. Deleted after the file. */
async function createUser(email: string, confirmed: boolean): Promise<User> {
  const { data, error } = await actors.admin.auth.admin.createUser({
    email,
    password: crypto.randomUUID(),
    email_confirm: confirmed,
  })
  if (error) throw error
  createdIds.push(data.user.id)
  return data.user
}

async function confirm(userId: string): Promise<void> {
  const { error } = await actors.admin.auth.admin.updateUserById(userId, { email_confirm: true })
  if (error) throw error
}

/** What is really stored, whatever RLS says. */
async function readEntries(userId: string): Promise<Entry[]> {
  const { rows } = await db.query<Entry>(
    `select id, user_id, amount, source, reason, expires_at, reference, vehicle_id, created_at
    from public.credit_ledger where user_id = $1 order by created_at, reference`,
    [userId],
  )
  return rows
}

/** The random reference of the trial entry of a user. */
async function trialReference(userId: string): Promise<string> {
  const trial = (await readEntries(userId)).find(({ source }) => source === 'trial')
  if (!trial) throw new Error('The user has no trial entry')
  return trial.reference
}

async function readBalance(userId: string): Promise<Balance | undefined> {
  const { rows } = await db.query<Balance>(
    'select * from public.credit_balances where user_id = $1',
    [userId],
  )
  return rows[0]
}

const trialOf = (userId: string) => ({
  id: expect.any(String) as string,
  user_id: userId,
  amount: 1,
  source: 'trial',
  reason: 'grant',
  expires_at: null,
  reference: expect.stringMatching(/^trial:/) as string,
  vehicle_id: null,
  created_at: expect.any(Date) as Date,
})

const balanceOf = (userId: string, values: Partial<Balance>): Balance => ({
  user_id: userId,
  balance: 0,
  subscription: 0,
  trial: 0,
  purchase: 0,
  ...values,
})

/** A grant that `service_role` may insert, with a fresh reference. */
const purchaseFor = (userId: string, values: Partial<Entry> = {}) => ({
  user_id: userId,
  amount: 1,
  source: 'purchase',
  reason: 'grant',
  reference: `purchase:${crypto.randomUUID()}`,
  ...values,
})

async function insertAsService(values: object) {
  return actors.admin.from('credit_ledger').insert(values)
}

describe('trial grant', () => {
  test('an unconfirmed sign-up has nothing, and gets one trial when the email is confirmed', async () => {
    const email = newTestEmail()
    emails.push(email)
    const { data, error } = await actors.anonymous.auth.signUp({
      email,
      password: crypto.randomUUID(),
    })
    if (error) throw error
    if (!data.user) throw new Error('The sign-up created no user')
    createdIds.push(data.user.id)
    const { id } = data.user

    expect(await readEntries(id)).toEqual([])
    expect(await readBalance(id)).toBeUndefined()

    await confirm(id)

    expect(await readEntries(id)).toEqual([trialOf(id)])
    expect(await readBalance(id)).toEqual(balanceOf(id, { balance: 1, trial: 1 }))
  })

  test('a user created confirmed, as with Google, gets one trial', async () => {
    const user = await createUser(newTestEmail(), true)

    expect(await readEntries(user.id)).toEqual([trialOf(user.id)])
    expect(await readBalance(user.id)).toEqual(balanceOf(user.id, { balance: 1, trial: 1 }))
  })

  test('re-confirmation, email change and identity linking give no second trial', async () => {
    const user = await createUser(newTestEmail(), true)

    // Re-confirmation, and a confirmation removed then set again.
    await rollBackAfter(db, async () => {
      await db.query('update auth.users set email_confirmed_at = now() where id = $1', [user.id])
      await db.query('update auth.users set email_confirmed_at = null where id = $1', [user.id])
      await db.query('update auth.users set email_confirmed_at = now() where id = $1', [user.id])
      expect(await readEntries(user.id)).toEqual([trialOf(user.id)])
    })

    // Email change to an address that never had a trial.
    const changed = await actors.admin.auth.admin.updateUserById(user.id, {
      email: newTestEmail(),
      email_confirm: true,
    })
    expect(changed.error).toBeNull()

    // Google linked to the verified account: the auth server confirms the email again.
    await confirm(user.id)

    expect(await readEntries(user.id)).toEqual([trialOf(user.id)])
  })

  test('the backfill gives one trial to each verified user, none to the others, and runs twice', async () => {
    const unconfirmed = await createUser(newTestEmail(), false)
    // Two verified aliases of one mailbox: one trial between them.
    const local = `harness${crypto.randomUUID().replaceAll('-', '')}`
    const aliases = [
      await createUser(`${local}@gmail.com`, true),
      await createUser(`${local.slice(0, 3)}.${local.slice(3)}+pro@gmail.com`, true),
    ]
    const directory = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))
    const file = readdirSync(directory).find((name) => name.endsWith('_credit_ledger.sql'))
    if (!file) throw new Error('The migration of credit_ledger is missing')
    const migration = readFileSync(directory + file, 'utf8')
    const backfill = migration.split(BACKFILL_MARKER)[1]
    if (!backfill) throw new Error('The backfill marker is missing')

    await rollBackAfter(db, async () => {
      await db.query(`
        drop trigger grant_trial_credit on auth.users;
        drop table public.credit_ledger cascade;
        drop table public.trial_claims;
        drop function public.grant_trial_credit();
        drop function public.refuse_credit_ledger_change();
        drop function public.canonical_email(text);
      `)
      await db.query(migration)
      const count = async () => {
        const { rows } = await db.query<{ id: string; trials: number }>(
          `select users.id, count(ledger.id)::int as trials
          from auth.users left join public.credit_ledger as ledger
            on ledger.user_id = users.id and ledger.source = 'trial'
          where users.id = any($1) group by users.id order by users.id`,
          [[actors.userA.id, actors.userB.id, unconfirmed.id]],
        )
        return rows
      }
      const expected = [
        { id: actors.userA.id, trials: 1 },
        { id: actors.userB.id, trials: 1 },
        { id: unconfirmed.id, trials: 0 },
      ].sort((a, b) => a.id.localeCompare(b.id))

      const aliasTrials = async () => {
        const { rows } = await db.query<{ n: number }>(
          `select count(*)::int as n from public.credit_ledger
          where source = 'trial' and user_id = any($1)`,
          [aliases.map((user) => user.id)],
        )
        return rows
      }

      expect(await count()).toEqual(expected)
      expect(await aliasTrials()).toEqual([{ n: 1 }])
      const { rows: before } = await db.query('select count(*)::int as n from public.trial_claims')

      await db.query(backfill)

      expect(await count()).toEqual(expected)
      expect(await aliasTrials()).toEqual([{ n: 1 }])
      expect((await db.query('select count(*)::int as n from public.trial_claims')).rows).toEqual(
        before,
      )
    })
  })
})

describe('one trial per email', () => {
  test('a new account with the same email, in another case, gets no trial', async () => {
    const email = newTestEmail()
    const first = await createUser(email, true)
    expect(await readEntries(first.id)).toEqual([trialOf(first.id)])
    const deleted = await actors.admin.auth.admin.deleteUser(first.id)
    expect(deleted.error).toBeNull()

    const second = await createUser(email.toUpperCase(), false)
    await confirm(second.id)

    expect(await readEntries(second.id)).toEqual([])
    expect(await readBalance(second.id)).toBeUndefined()
  })

  test('a new account with an alias of the email gets no trial', async () => {
    const local = `harness${crypto.randomUUID().replaceAll('-', '')}`
    const first = await createUser(`${local}@gmail.com`, true)
    expect(await readEntries(first.id)).toEqual([trialOf(first.id)])

    for (const alias of [
      `${local.slice(0, 3)}.${local.slice(3)}+pro@GoogleMail.com`,
      `${local}+other@gmail.com`,
    ]) {
      const user = await createUser(alias, false)
      await confirm(user.id)
      expect(await readEntries(user.id)).toEqual([])
    }
  })

  test('two alias accounts confirmed at the same time get one trial', async () => {
    const local = `harness${crypto.randomUUID().replaceAll('-', '')}`
    const one = await createUser(`${local}+one@example.test`, false)
    const two = await createUser(`${local}+two@example.test`, false)
    const first = await openDatabase()
    const second = await openDatabase()
    try {
      const confirmIn = (connection: Client, id: string) =>
        connection.query('update auth.users set email_confirmed_at = now() where id = $1', [id])
      await first.query('begin')
      await second.query('begin')
      await confirmIn(first, one.id)
      // Waits for the first transaction, which holds the claim of the email.
      const waiting = confirmIn(second, two.id)
      await first.query('commit')
      await waiting
      await second.query('commit')
    } finally {
      await first.end()
      await second.end()
    }

    const trials = [...(await readEntries(one.id)), ...(await readEntries(two.id))]
    expect(trials).toHaveLength(1)
    expect(trials[0]?.user_id).toBe(one.id)
  })

  test.each([
    ['Jean.Dupont+pro@Gmail.com', 'jeandupont@gmail.com'],
    ['jeandupont@googlemail.com', 'jeandupont@gmail.com'],
    ['j.e.a.n.dupont@gmail.com', 'jeandupont@gmail.com'],
    ['user+tag@example.com', 'user@example.com'],
    ['user+a+b@example.com', 'user@example.com'],
    ['First.Last@Example.com', 'first.last@example.com'],
    ['first-last@example.com', 'first-last@example.com'],
    ['  USER@EXAMPLE.COM \t', 'user@example.com'],
    ['user@example.com.', 'user@example.com'],
    ['j.d+x@gmail.com.', 'jd@gmail.com'],
    ['a@b@example.com', 'a@b@example.com'],
    ['+tag@example.com', null],
    ['.@gmail.com', null],
    ['user@', null],
    ['@example.com', null],
    ['no-at-sign', null],
    ['', null],
  ])('canonical_email(%j) is %j', async (email, canonical) => {
    const { rows } = await db.query('select public.canonical_email($1) as canonical', [email])

    expect(rows).toEqual([{ canonical }])
  })
})

describe('balance', () => {
  test('expired entries do not count, and an expiry of now() is expired', async () => {
    const user = await createUser(newTestEmail(), true)
    const past = new Date(Date.now() - 60_000).toISOString()
    const future = new Date(Date.now() + 3_600_000).toISOString()

    for (const values of [
      purchaseFor(user.id, { expires_at: past }),
      purchaseFor(user.id, { source: 'subscription', amount: 5, expires_at: future }),
      purchaseFor(user.id, { amount: 2 }),
    ]) {
      expect((await insertAsService(values)).error).toBeNull()
    }

    expect(await readBalance(user.id)).toEqual(
      balanceOf(user.id, { balance: 8, trial: 1, subscription: 5, purchase: 2 }),
    )

    await rollBackAfter(db, async () => {
      await db.query(
        `insert into public.credit_ledger (user_id, amount, source, reason, reference, expires_at)
        values ($1, 4, 'subscription', 'grant', $2, now())`,
        [user.id, `subscription:${crypto.randomUUID()}`],
      )
      expect(await readBalance(user.id)).toEqual(
        balanceOf(user.id, { balance: 8, trial: 1, subscription: 5, purchase: 2 }),
      )
    })
  })

  test('a user whose only entries expired has no balance row', async () => {
    await rollBackAfter(db, async () => {
      const user = await createUser(newTestEmail(), false)
      await db.query(
        `insert into public.credit_ledger (user_id, amount, source, reason, reference, expires_at)
        values ($1, 3, 'purchase', 'grant', $2, now() - interval '1 day')`,
        [user.id, `purchase:${crypto.randomUUID()}`],
      )
      expect(await readBalance(user.id)).toBeUndefined()
    })
  })
})

describe('access of the client', () => {
  const ledgerOf = (actor: 'userA' | 'userB') => actors[actor].client.from('credit_ledger')

  async function snapshot() {
    return [await readEntries(actors.userA.id), await readEntries(actors.userB.id)]
  }

  test('each user reads exactly their entries and their balance', async () => {
    for (const actor of ['userA', 'userB'] as const) {
      const { id } = actors[actor]
      const entries = await actors[actor].client.from('credit_ledger').select()
      const balances = await actors[actor].client.from('credit_balances').select()

      expect(entries.error).toBeNull()
      expect(entries.data).toEqual(
        (await readEntries(id)).map((entry) => ({
          ...entry,
          created_at: expect.any(String) as string,
        })),
      )
      expect(entries.data).toHaveLength(1)
      expect(balances.error).toBeNull()
      expect(balances.data).toEqual([balanceOf(id, { balance: 1, trial: 1 })])
    }
  })

  test('the visitor is denied', async () => {
    const ledger = await actors.anonymous.from('credit_ledger').select()
    const balances = await actors.anonymous.from('credit_balances').select()
    const claims = await actors.anonymous.from('trial_claims').select()

    expect([ledger, balances, claims].map(({ error }) => error?.code)).toEqual([
      '42501',
      '42501',
      '42501',
    ])
  })

  test.each([
    ['their own', () => actors.userA.id],
    ['another user', () => actors.userB.id],
  ])('A cannot insert, update, upsert or delete an entry of %s', async (_, owner) => {
    const before = await snapshot()
    const reference = await trialReference(owner())
    const values = purchaseFor(owner())

    const answers = [
      await ledgerOf('userA').insert(values),
      await ledgerOf('userA').update({ amount: 1000 }).eq('reference', reference),
      await ledgerOf('userA').upsert(
        { ...values, reference, amount: 1000 },
        { onConflict: 'reference' },
      ),
      await ledgerOf('userA').delete().eq('reference', reference),
    ]

    expect(answers.map(({ error }) => error?.code)).toEqual(['42501', '42501', '42501', '42501'])
    expect(await snapshot()).toEqual(before)
  })

  test('clients cannot read the trial claims or call the functions', async () => {
    const claims = await actors.userA.client.from('trial_claims').select()
    const { rows } = await db.query(
      `select role, has_function_privilege(role, 'public.canonical_email(text)', 'execute') as canonical,
        has_function_privilege(role, 'public.grant_trial_credit()', 'execute') as grant
      from unnest(array['anon', 'authenticated']) as role`,
    )

    expect(claims.error?.code).toBe('42501')
    expect(rows).toEqual([
      { role: 'anon', canonical: false, grant: false },
      { role: 'authenticated', canonical: false, grant: false },
    ])
  })
})

describe('append-only', () => {
  test('service_role inserts, but cannot update, delete or truncate', async () => {
    const user = await createUser(newTestEmail(), true)
    expect((await insertAsService(purchaseFor(user.id))).error).toBeNull()
    const before = await readEntries(user.id)
    const reference = await trialReference(user.id)

    const update = await actors.admin
      .from('credit_ledger')
      .update({ amount: 1000 })
      .eq('reference', reference)
    const remove = await actors.admin.from('credit_ledger').delete().eq('reference', reference)
    const truncate = rollBackAfter(db, async () => {
      await db.query('set local role service_role')
      await db.query('truncate public.credit_ledger')
    })

    expect(update.error?.code).toBe('42501')
    expect(remove.error?.code).toBe('42501')
    await expect(truncate).rejects.toMatchObject({ code: '42501' })
    expect(await readEntries(user.id)).toEqual(before)
  })

  test.each([
    ['update', `update public.credit_ledger set amount = 1000 where reference = $1`],
    ['update to null', `update public.credit_ledger set user_id = null where reference = $1`],
    ['delete', `delete from public.credit_ledger where reference = $1`],
    ['truncate', `truncate public.credit_ledger`],
  ])('the table owner cannot %s', async (_, sql) => {
    const user = await createUser(newTestEmail(), true)
    const before = await readEntries(user.id)

    await expect(
      rollBackAfter(db, () =>
        db.query(sql, sql.includes('$1') ? [before[0]?.reference] : undefined),
      ),
    ).rejects.toMatchObject({ message: 'append_only' })
    expect(await readEntries(user.id)).toEqual(before)
  })

  test('a reference that exists is refused', async () => {
    const before = await readEntries(actors.userB.id)
    const { error } = await insertAsService(
      purchaseFor(actors.userB.id, { reference: await trialReference(actors.userA.id) }),
    )

    expect(error?.code).toBe('23505')
    expect(error?.message).toContain('credit_ledger_reference_key')
    expect(await readEntries(actors.userB.id)).toEqual(before)
    expect(await readEntries(actors.userA.id)).toEqual([trialOf(actors.userA.id)])
  })

  test('a second trial for the same user is refused', async () => {
    const { error } = await insertAsService({
      user_id: actors.userA.id,
      amount: 1,
      source: 'trial',
      reason: 'grant',
      reference: `trial:${crypto.randomUUID()}`,
    })

    expect(error?.code).toBe('23505')
    expect(error?.message).toContain('credit_ledger_one_trial')
    expect(await readEntries(actors.userA.id)).toEqual([trialOf(actors.userA.id)])
  })

  test.each<[string, Partial<Entry>]>([
    ['an unknown source', { source: 'gift' }],
    ['an unknown reason', { reason: 'bonus' }],
    ['a grant of 0', { amount: 0 }],
    ['a negative grant', { amount: -1 }],
    ['a grant with a vehicle', { vehicle_id: crypto.randomUUID() }],
    ['a trial grant of 2', { source: 'trial', amount: 2 }],
    ['a debit of -2', { reason: 'debit', amount: -2, vehicle_id: crypto.randomUUID() }],
    ['a debit of 1', { reason: 'debit', amount: 1, vehicle_id: crypto.randomUUID() }],
    ['a refund of 2', { reason: 'refund', amount: 2, vehicle_id: crypto.randomUUID() }],
    ['a refund of -1', { reason: 'refund', amount: -1, vehicle_id: crypto.randomUUID() }],
  ])('%s is refused', async (_, values) => {
    const before = await readEntries(actors.userB.id)
    const { error } = await insertAsService(purchaseFor(actors.userB.id, values))

    expect(error?.code).toBe('23514')
    expect(await readEntries(actors.userB.id)).toEqual(before)
  })

  test.each<[string, Partial<Entry>]>([
    ['a debit', { reason: 'debit', amount: -1, vehicle_id: crypto.randomUUID() }],
    ['a refund', { reason: 'refund', amount: 1, vehicle_id: crypto.randomUUID() }],
    ['a subscription grant of 6', { source: 'subscription', amount: 6 }],
  ])('%s is accepted', async (_, values) => {
    await rollBackAfter(db, async () => {
      // The vehicle of an entry exists.
      if (values.vehicle_id) {
        await db.query(
          `insert into public.vehicles (id, user_id, idempotency_key, specs, original_photos)
          values ($1, $2, gen_random_uuid(), '{}', array['test'])`,
          [values.vehicle_id, actors.userB.id],
        )
      }
      await db.query('set local role service_role')
      await db.query(
        `insert into public.credit_ledger (user_id, amount, source, reason, reference, vehicle_id)
        values ($1, $2, $3, $4, $5, $6)`,
        [
          actors.userB.id,
          values.amount,
          values.source ?? 'purchase',
          values.reason ?? 'grant',
          `test:${crypto.randomUUID()}`,
          values.vehicle_id ?? null,
        ],
      )
    })
  })
})

describe('deletion of the user', () => {
  test('the entries are kept without the user, counted by no balance, and stay append-only', async () => {
    const user = await createUser(newTestEmail(), true)
    expect((await insertAsService(purchaseFor(user.id, { amount: 3 }))).error).toBeNull()
    const before = await readEntries(user.id)

    const { error } = await actors.admin.auth.admin.deleteUser(user.id)
    expect(error).toBeNull()

    const { rows } = await db.query<Entry>(
      `select id, user_id, amount, source, reason, expires_at, reference, vehicle_id, created_at
      from public.credit_ledger where id = any($1) order by created_at, reference`,
      [before.map((entry) => entry.id)],
    )
    expect(rows).toEqual(before.map((entry) => ({ ...entry, user_id: null })))
    expect(rows.map((entry) => entry.source)).toContain('trial')
    for (const entry of rows) expect(entry.reference).not.toContain(user.id)
    const anonymous = await db.query(
      'select count(*)::int as n from public.credit_balances where user_id is null',
    )
    expect(anonymous.rows).toEqual([{ n: 0 }])
    const seen = await actors.userA.client
      .from('credit_ledger')
      .select()
      .in(
        'id',
        before.map((entry) => entry.id),
      )
    expect(seen).toMatchObject({ error: null, data: [] })

    await expect(
      rollBackAfter(db, () =>
        db.query('update public.credit_ledger set amount = 2 where id = $1', [rows[0]?.id]),
      ),
    ).rejects.toMatchObject({ message: 'append_only' })
  })
})
