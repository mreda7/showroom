import type { User } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'
import { newTestEmail } from './support/sweep'

interface Event {
  name: string
  user_id: string | null
  reference: string
  properties: unknown
}

let db: Client
let actors: TestActors
const createdIds: string[] = []

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  // The events of a deleted account stay: these ones are removed first.
  await db.query('delete from public.events where user_id = any($1::uuid[])', [createdIds])
  for (const id of createdIds) await actors.admin.auth.admin.deleteUser(id)
  await actors.cleanup()
  await db.end()
})

/** A user created through the auth server, as a sign-up does. */
async function signUp(confirmed: boolean, email = newTestEmail()): Promise<User> {
  const { data, error } = await actors.admin.auth.admin.createUser({
    email,
    password: crypto.randomUUID(),
    email_confirm: confirmed,
  })
  if (error) throw error
  createdIds.push(data.user.id)
  return data.user
}

/** A user inserted as `postgres`, inside the transaction of the test. Unconfirmed: no trial. */
async function insertUser(confirmed = false): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.users (id, email, email_confirmed_at)
    values (gen_random_uuid(), $1, case when $2 then now() end)
    returning id`,
    [newTestEmail(), confirmed],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No user was inserted')
  return id
}

async function eventsOf(userId: string): Promise<Event[]> {
  const { rows } = await db.query<Event>(
    `select name, user_id, reference, properties from public.events
    where user_id = $1 order by created_at, name`,
    [userId],
  )
  return rows
}

async function namesOf(userId: string): Promise<string[]> {
  return (await eventsOf(userId)).map(({ name }) => name)
}

async function grant(userId: string, source: 'purchase' | 'subscription'): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, 3, $2, 'grant', $2 || ':' || gen_random_uuid())
    returning id`,
    [userId, source],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No grant was inserted')
  return id
}

/** A pack that debits its credit, then leaves `processing` with `status`. */
async function runPack(userId: string, status: 'completed' | 'failed'): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `select id from public.start_vehicle_pack($1, gen_random_uuid(), null, '{}', 'modern_showroom',
      true, array['test'])`,
    [userId],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('No vehicle was created')
  await db.query('update public.vehicles set status = $2 where id = $1', [id, status])
  return id
}

/** Gives the user a trial credit, as a confirmation does, without the email checks. */
async function grantTrial(userId: string) {
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference)
    values ($1, 1, 'trial', 'grant', 'trial:' || gen_random_uuid())`,
    [userId],
  )
}

/** Makes every insert of an event of this user fail, until the end of the transaction. */
async function breakEventsOf(userId: string) {
  await db.query(
    `alter table public.events add constraint events_test_broken
    check (user_id is distinct from '${userId}'::uuid) not valid`,
  )
}

describe('signup_completed', () => {
  test('is recorded when an account is created verified, once', async () => {
    const user = await signUp(true)

    expect(await eventsOf(user.id)).toEqual([
      {
        name: 'signup_completed',
        user_id: user.id,
        reference: expect.stringMatching(/^signup_completed:[0-9a-f-]{36}$/) as string,
        properties: {},
      },
    ])
    // The reference is random: it never names the account.
    expect((await eventsOf(user.id))[0]?.reference).not.toContain(user.id)
  })

  test('waits for the email to be verified, and a second confirmation adds nothing', async () => {
    const user = await signUp(false)
    expect(await namesOf(user.id)).toEqual([])

    const first = await actors.admin.auth.admin.updateUserById(user.id, { email_confirm: true })
    expect(first.error).toBeNull()
    expect(await namesOf(user.id)).toEqual(['signup_completed'])

    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [user.id])
    expect(await namesOf(user.id)).toEqual(['signup_completed'])
  })

  test('a sign-up still succeeds when the event cannot be written', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await breakEventsOf(id)
      await db.query('update auth.users set email_confirmed_at = now() where id = $1', [id])

      const { rows } = await db.query(
        'select email_confirmed_at is not null as confirmed from auth.users where id = $1',
        [id],
      )
      expect(rows).toEqual([{ confirmed: true }])
      expect(await namesOf(id)).toEqual([])
    })
  })
})

describe('free_pack_generated', () => {
  test('is recorded when the trial pack is completed', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      const vehicle = await runPack(id, 'completed')

      expect(await eventsOf(id)).toEqual([
        {
          name: 'free_pack_generated',
          user_id: id,
          reference: `free_pack_generated:${vehicle}`,
          properties: {},
        },
      ])
    })
  })

  test('a failed pack records nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      await runPack(id, 'failed')
      expect(await namesOf(id)).toEqual([])
    })
  })

  test('a paid pack records no free_pack_generated', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grant(id, 'purchase')
      await runPack(id, 'completed')
      expect(await namesOf(id)).toEqual(['pack_purchased'])
    })
  })

  test('a second trial pack after a refund adds nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      const first = await runPack(id, 'completed')
      await db.query('select public.refund_credit($1)', [first])
      await runPack(id, 'completed')

      expect(await namesOf(id)).toEqual(['free_pack_generated'])
    })
  })

  test('a failed trial pack, refunded, then completed, is recorded once', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      const failed = await runPack(id, 'failed')
      await db.query('select public.refund_credit($1)', [failed])
      const completed = await runPack(id, 'completed')

      expect((await eventsOf(id)).map(({ reference }) => reference)).toEqual([
        `free_pack_generated:${completed}`,
      ])
    })
  })

  test('a pack still completes when the event cannot be written', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      await breakEventsOf(id)
      const vehicle = await runPack(id, 'completed')

      const { rows } = await db.query('select status from public.vehicles where id = $1', [vehicle])
      expect(rows).toEqual([{ status: 'completed' }])
      expect(await namesOf(id)).toEqual([])
    })
  })
})

describe('checkout_started', () => {
  test('is recorded when a session is reserved, and the same session again adds nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      const { rows } = await db.query<{ id: string }>(
        `select id from public.reserve_checkout($1, 'discovery', 3)`,
        [id],
      )
      const session = rows[0]?.id
      await db.query(
        `update public.checkout_sessions set status = 'open', stripe_session_id = $2 where id = $1`,
        [session, `cs_test_${crypto.randomUUID()}`],
      )
      const again = await db.query<{ id: string }>(
        `select id from public.reserve_checkout($1, 'discovery', 3)`,
        [id],
      )
      expect(again.rows[0]?.id).toBe(session)

      expect(await eventsOf(id)).toEqual([
        {
          name: 'checkout_started',
          user_id: id,
          reference: `checkout_started:${session}`,
          properties: {},
        },
      ])
    })
  })
})

describe('pack_purchased', () => {
  test('is recorded for each purchase, and a retried webhook adds nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      const session = `cs_test_${crypto.randomUUID()}`
      await db.query(
        `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
        values ($1, 'discovery', 3, $2, 'open')`,
        [id, session],
      )
      await db.query('select public.grant_checkout($1)', [session])
      await db.query('select public.grant_checkout($1)', [session])
      const second = await grant(id, 'purchase')

      const { rows } = await db.query<{ id: string }>(
        `select id from public.credit_ledger where reference = 'checkout:' || $1`,
        [session],
      )
      // The session row itself records its checkout_started.
      const payments = (await eventsOf(id)).filter(({ name }) => name !== 'checkout_started')
      expect(payments.map(({ name, reference }) => [name, reference]).sort()).toEqual(
        [
          ['pack_purchased', `pack_purchased:${rows[0]?.id}`],
          ['pack_purchased', `pack_purchased:${second}`],
        ].sort(),
      )
    })
  })

  test('a payment still succeeds when the event cannot be written', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await breakEventsOf(id)
      const entry = await grant(id, 'purchase')

      const { rows } = await db.query('select 1 from public.credit_ledger where id = $1', [entry])
      expect(rows).toHaveLength(1)
      expect(await namesOf(id)).toEqual([])
    })
  })

  test('a trial grant, a debit and a refund record nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      await grantTrial(id)
      const vehicle = await runPack(id, 'failed')
      await db.query('select public.refund_credit($1)', [vehicle])
      expect(await namesOf(id)).toEqual([])
    })
  })
})

describe('subscription_paid', () => {
  test('is recorded for the first payment only: a renewal adds nothing', async () => {
    await rollBackAfter(db, async () => {
      const id = await insertUser()
      const first = await grant(id, 'subscription')
      await grant(id, 'subscription')

      expect(await eventsOf(id)).toEqual([
        {
          name: 'subscription_paid',
          user_id: id,
          reference: `subscription_paid:${first}`,
          properties: {},
        },
      ])
    })
  })
})

describe('privacy and access', () => {
  test('no event holds an email or an IP address', async () => {
    const email = newTestEmail()
    const user = await signUp(true, email)
    // As a sign-in records it.
    await db.query(`update auth.users set last_sign_in_at = now() where id = $1`, [user.id])
    await grant(user.id, 'purchase')
    await grant(user.id, 'subscription')

    const text = JSON.stringify(await eventsOf(user.id))
    expect(await namesOf(user.id)).toEqual(
      expect.arrayContaining(['signup_completed', 'pack_purchased', 'subscription_paid']),
    )
    expect(text).not.toContain(email)
    expect(text).not.toContain(email.split('@')[0])
    expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('no role may execute the trigger function', async () => {
    const { rows } = await db.query(
      `select role from unnest(array['anon', 'authenticated', 'service_role']) as role
      where has_function_privilege(role, 'public.record_funnel_event()', 'execute')`,
    )
    expect(rows).toEqual([])
  })

  test('the guard passes', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})
