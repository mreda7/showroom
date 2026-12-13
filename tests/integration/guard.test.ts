import type { Client } from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { openDatabase, rollBackAfter } from './support/database'
import { findUnsafeObjects } from './support/guard'

let db: Client

beforeAll(async () => {
  db = await openDatabase()
})

afterAll(async () => {
  await db.end()
})

/** What the guard reports while the given objects exist. They never outlive the call. */
function problemsWith(sql: string, allowedFunctions?: string[]): Promise<string[]> {
  return rollBackAfter(db, async () => {
    await db.query(sql)
    return findUnsafeObjects(db, allowedFunctions)
  })
}

// The guard itself: it fails CI when a migration adds an unsafe object.
test('the migrations leave no unsafe object', async () => {
  expect(await findUnsafeObjects(db)).toEqual([])
})

test('reports a table without RLS', async () => {
  expect(await problemsWith('create table public.probe (id int)')).toEqual([
    'table public.probe: RLS is not enabled',
  ])
  expect(
    await problemsWith(
      'create table public.probe (id int); alter table public.probe enable row level security',
    ),
  ).toEqual([])
})

test('reports a view without security_invoker', async () => {
  const problem = ['view public.probe: security_invoker is not enabled']

  expect(await problemsWith('create view public.probe as select 1 as id')).toEqual(problem)
  expect(
    await problemsWith('create view public.probe with (security_invoker = off) as select 1 as id'),
  ).toEqual(problem)
  expect(await problemsWith('create materialized view public.probe as select 1 as id')).toEqual(
    problem,
  )
  expect(
    await problemsWith('create view public.probe with (security_invoker = on) as select 1 as id'),
  ).toEqual([])
})

test('reports a SECURITY DEFINER function that a client role can execute', async () => {
  const create = `create function public.probe(value int) returns int
    language sql security definer set search_path = '' as 'select 1';`
  const problem = ['function public.probe(integer): SECURITY DEFINER and executable by a client']

  for (const role of ['anon', 'authenticated', 'public']) {
    const grant = `grant execute on function public.probe(int) to ${role};`
    expect(await problemsWith(create + grant)).toEqual(problem)
    expect(
      await problemsWith(create + grant, [
        'public.probe(integer)',
        'supabase_functions.http_request()',
      ]),
    ).toEqual([])
  }
  expect(await problemsWith(create)).toEqual([])
})
