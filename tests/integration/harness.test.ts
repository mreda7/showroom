import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  createSampleTable,
  dropSampleTable,
  insertSampleRows,
  SAMPLE_TABLE,
  type SampleRows,
} from './fixtures/sample-table'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { findIsolationLeaks } from './support/isolation'
import { sweepTestData } from './support/sweep'

let db: Client

beforeAll(async () => {
  db = await openDatabase()
})

afterAll(async () => {
  await db.end()
})

async function countUsers(ids: string[]): Promise<number> {
  const { rowCount } = await db.query('select id from auth.users where id = any($1)', [ids])
  return rowCount ?? 0
}

describe('with two users and a sample table', () => {
  let actors: TestActors
  let rows: SampleRows

  beforeAll(async () => {
    actors = await createTestActors()
    await createSampleTable(db, actors.admin)
  })

  afterAll(async () => {
    await dropSampleTable(db)
    await actors.cleanup()
  })

  beforeEach(async () => {
    rows = await insertSampleRows(db, actors)
  })

  test('A and B hold real sessions with different ids, the visitor has none', async () => {
    const [a, b, visitor] = await Promise.all([
      actors.userA.client.auth.getUser(),
      actors.userB.client.auth.getUser(),
      actors.anonymous.auth.getSession(),
    ])

    expect(a.data.user?.id).toBe(actors.userA.id)
    expect(b.data.user?.id).toBe(actors.userB.id)
    expect(actors.userA.id).not.toBe(actors.userB.id)
    expect(a.data.user?.email).toMatch(/@example\.test$/)
    expect(visitor.data.session).toBeNull()
  })

  test('A reads exactly their row, and so does B', async () => {
    const a = await actors.userA.client.from('rls_harness_sample').select()
    const b = await actors.userB.client.from('rls_harness_sample').select()

    expect(a.error).toBeNull()
    expect(a.data).toEqual([rows.ofA])
    expect(b.error).toBeNull()
    expect(b.data).toEqual([rows.ofB])
  })

  test('the visitor is denied', async () => {
    const { data, error } = await actors.anonymous.from('rls_harness_sample').select()

    expect(error?.code).toBe('42501')
    expect(data).toBeNull()
  })

  test('A cannot update, delete or insert a row of B', async () => {
    const table = () => actors.userA.client.from('rls_harness_sample')
    await table().update({ label: 'changed' }).eq('id', rows.ofB.id)
    await table().delete().eq('id', rows.ofB.id)
    const insert = await table().insert({
      id: crypto.randomUUID(),
      user_id: actors.userB.id,
      label: 'forged',
    })

    expect(insert.error?.code).toBe('42501')
    const { data } = await actors.admin.from('rls_harness_sample').select()
    expect(data).toHaveLength(2)
    expect(data).toEqual(expect.arrayContaining([rows.ofA, rows.ofB]))
  })

  test('the isolation check passes on the sample table', async () => {
    expect(await findIsolationLeaks(actors, rows)).toEqual([])
  })

  test('the isolation check detects a permissive policy', async () => {
    await db.query(
      `create policy leak on ${SAMPLE_TABLE} for all to authenticated using (true) with check (true)`,
    )
    try {
      expect(await findIsolationLeaks(actors, rows)).toEqual([
        'A reads rows of B',
        'B reads rows of A',
        'A updates a row of B',
        'A deletes a row of B',
        'A inserts a row owned by B',
      ])
    } finally {
      await db.query(`drop policy leak on ${SAMPLE_TABLE}`)
    }
  })

  test('the isolation check detects a table open to visitors', async () => {
    await db.query(`
      grant select on ${SAMPLE_TABLE} to anon;
      create policy leak on ${SAMPLE_TABLE} for select to anon using (true);
    `)
    try {
      expect(await findIsolationLeaks(actors, rows)).toEqual(['the visitor is not denied'])
    } finally {
      await db.query(`
        drop policy leak on ${SAMPLE_TABLE};
        revoke select on ${SAMPLE_TABLE} from anon;
      `)
    }
  })
})

test('cleanup deletes the users', async () => {
  const { userA, userB, cleanup } = await createTestActors()
  expect(await countUsers([userA.id, userB.id])).toBe(2)

  await cleanup()

  expect(await countUsers([userA.id, userB.id])).toBe(0)
})

test('the sweep removes what an interrupted run leaves', async () => {
  const { userA, userB, admin } = await createTestActors()
  await createSampleTable(db, admin)

  await sweepTestData(db)

  expect(await countUsers([userA.id, userB.id])).toBe(0)
  const { rows } = await db.query('select to_regclass($1) as found', [SAMPLE_TABLE])
  expect(rows).toEqual([{ found: null }])
})
