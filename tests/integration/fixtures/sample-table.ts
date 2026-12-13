import type { SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { vi } from 'vitest'

import type { TestActors } from '../support/actors'

/** Exists only while a test needs it: a migration would ship it to production. */
export const SAMPLE_TABLE = 'public.rls_harness_sample'

export interface SampleRow {
  id: string
  user_id: string
  label: string
}

export interface SampleRows {
  ofA: SampleRow
  ofB: SampleRow
}

export async function createSampleTable(db: Client, admin: SupabaseClient): Promise<void> {
  await dropSampleTable(db)
  await db.query(`
    create table ${SAMPLE_TABLE} (
      id uuid primary key,
      user_id uuid not null,
      label text not null
    );
    alter table ${SAMPLE_TABLE} enable row level security;
    grant select, insert, update, delete on ${SAMPLE_TABLE} to authenticated;
    create policy "owners manage their rows" on ${SAMPLE_TABLE}
      for all to authenticated
      using ((select auth.uid()) = user_id)
      with check ((select auth.uid()) = user_id);
  `)
  // The API learns about a new table a moment later.
  await vi.waitFor(
    async () => {
      const { error } = await admin.from('rls_harness_sample').select().limit(1)
      if (error) throw error
    },
    { timeout: 10_000, interval: 100 },
  )
}

export async function dropSampleTable(db: Client): Promise<void> {
  await db.query(`drop table if exists ${SAMPLE_TABLE}`)
}

/** Empties the table, then gives one row to each user. */
export async function insertSampleRows(
  db: Client,
  { userA, userB }: TestActors,
): Promise<SampleRows> {
  const ofA = { id: crypto.randomUUID(), user_id: userA.id, label: 'row of A' }
  const ofB = { id: crypto.randomUUID(), user_id: userB.id, label: 'row of B' }
  await db.query(`truncate ${SAMPLE_TABLE}`)
  await db.query(`insert into ${SAMPLE_TABLE} values ($1, $2, $3), ($4, $5, $6)`, [
    ...Object.values(ofA),
    ...Object.values(ofB),
  ])
  return { ofA, ofB }
}
