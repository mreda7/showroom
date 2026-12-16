import type { Client } from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { PAGE_SIZE, readVehicles } from '@/lib/vehicle-list'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

let db: Client
let actors: TestActors

/** Inserts a completed vehicle as the owner of the tables, with its first output under its own id. */
async function seed(userId: string, createdAt: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.vehicles
      (user_id, idempotency_key, title, specs, original_photos, status, created_at)
    values ($1, gen_random_uuid(), 'Peugeot 308', '{}', array[$3], 'completed', $2)
    returning id`,
    [userId, createdAt, `${userId}/draft/photo`],
  )
  const id = rows[0]?.id
  if (!id) throw new Error('the vehicle was not created')
  await db.query(
    `update public.vehicles set generated_photos = array[user_id || '/' || id || '/0.jpg']
    where id = $1`,
    [id],
  )
  return id
}

/** The ids of the vehicles of this user, newest first, as the list must show them. */
async function expectedOrder(userId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    'select id from public.vehicles where user_id = $1 order by created_at desc, id desc',
    [userId],
  )
  return rows.map(({ id }) => id)
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
  const { userA, userB } = actors
  for (let second = 0; second < 21; second += 1) {
    // Two vehicles share the same instant, with microseconds.
    const instant = second === 11 ? 10 : second
    await seed(userA.id, `2026-12-16T10:00:${String(instant).padStart(2, '0')}.123456Z`)
  }
  await seed(userB.id, '2026-12-16T11:00:00Z')
  await seed(userB.id, '2026-12-16T10:00:10.123456Z')
})

afterAll(async () => {
  await actors.cleanup()
  await db.end()
})

test('two pages give every vehicle of the user once, newest first, and none of another user', async () => {
  const { userA, userB } = actors
  const expected = await expectedOrder(userA.id)

  const first = await readVehicles(userA.client)
  if (typeof first === 'string') throw new Error(first)
  expect(first.vehicles).toHaveLength(PAGE_SIZE)
  expect(first.next).toBeDefined()

  // A vehicle created meanwhile does not shift the next page.
  await seed(userA.id, '2026-12-16T12:00:00Z')
  const second = await readVehicles(userA.client, first.next)
  if (typeof second === 'string') throw new Error(second)
  expect(second.vehicles).toHaveLength(1)
  expect(second.next).toBeUndefined()

  const shown = [...first.vehicles, ...second.vehicles]
  expect(shown.map(({ id }) => id)).toEqual(expected)
  const othersIds = await expectedOrder(userB.id)
  expect(shown.filter(({ id }) => othersIds.includes(id))).toEqual([])
  for (const { id, thumbnailPath } of shown) {
    expect(thumbnailPath).toBe(`${userA.id}/${id}/0.jpg`)
  }
})

test('the list of a user is served by an index on its order', async () => {
  const { rows } = await db.query<{ indexdef: string }>(
    `select indexdef from pg_indexes where schemaname = 'public' and tablename = 'vehicles'`,
  )

  expect(rows.map(({ indexdef }) => indexdef)).toContainEqual(
    expect.stringContaining('(user_id, created_at DESC, id DESC)'),
  )
})
