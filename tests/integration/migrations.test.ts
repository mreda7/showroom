import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { Client } from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { SAMPLE_TABLE } from './fixtures/sample-table'
import { openDatabase, rollBackAfter } from './support/database'

const directory = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))
const files = readdirSync(directory).filter((file) => file.endsWith('.sql'))

let db: Client

beforeAll(async () => {
  db = await openDatabase()
})

afterAll(async () => {
  await db.end()
})

test('every migration file is applied', async () => {
  const { rows } = await db.query<{ version: string }>(
    'select version from supabase_migrations.schema_migrations order by version',
  )

  expect(files.length).toBeGreaterThan(0)
  expect(rows.map((row) => row.version)).toEqual(files.map((file) => file.split('_')[0]).sort())
})

test('the sample table is not part of the migrations', async () => {
  const { rows } = await db.query('select to_regclass($1) as found', [SAMPLE_TABLE])

  expect(rows).toEqual([{ found: null }])
  for (const file of files) {
    expect(readFileSync(directory + file, 'utf8')).not.toContain('rls_harness_sample')
  }
})

test.each(['anon', 'authenticated'])('new objects in public grant nothing to %s', async (role) => {
  await rollBackAfter(db, async () => {
    await db.query(`
      create table public.privilege_probe (id int);
      create sequence public.privilege_probe_seq;
      create function public.privilege_probe_fn() returns int language sql as 'select 1';
    `)
    const { rows } = await db.query(
      `select
        has_table_privilege($1, 'public.privilege_probe',
          'select, insert, update, delete, truncate, references, trigger, maintain') as on_table,
        has_sequence_privilege($1, 'public.privilege_probe_seq',
          'usage, select, update') as on_sequence,
        has_function_privilege($1, 'public.privilege_probe_fn()', 'execute') as on_function`,
      [role],
    )

    expect(rows).toEqual([{ on_table: false, on_sequence: false, on_function: false }])
  })
})
