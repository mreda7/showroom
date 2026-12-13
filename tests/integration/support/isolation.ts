import type { SupabaseClient } from '@supabase/supabase-js'

import type { SampleRow, SampleRows } from '../fixtures/sample-table'
import type { TestActors } from './actors'

const TABLE = 'rls_harness_sample'

async function readAll(client: SupabaseClient): Promise<SampleRow[]> {
  const { data, error } = await client.from(TABLE).select().overrideTypes<SampleRow[]>()
  if (error) throw error
  return data
}

/**
 * Tries each forbidden access and returns the ones that succeed, so an empty list means that the
 * table is isolated. Every write is judged by what `admin` reads afterwards, not by its response.
 */
export async function findIsolationLeaks(
  { userA, userB, anonymous, admin }: TestActors,
  { ofA, ofB }: SampleRows,
): Promise<string[]> {
  const leaks: string[] = []

  const rowsOfA = await readAll(userA.client)
  const rowsOfB = await readAll(userB.client)
  // Without this, a table that hides everything would look isolated.
  if (!rowsOfA.some((row) => row.id === ofA.id)) throw new Error('A cannot read their own row')
  if (!rowsOfB.some((row) => row.id === ofB.id)) throw new Error('B cannot read their own row')
  if (rowsOfA.length > 1) leaks.push('A reads rows of B')
  if (rowsOfB.length > 1) leaks.push('B reads rows of A')

  const visitor = await anonymous.from(TABLE).select()
  if (visitor.error?.code !== '42501') leaks.push('the visitor is not denied')

  const findRow = async (id: string) => (await readAll(admin)).find((row) => row.id === id)

  await userA.client.from(TABLE).update({ label: 'changed by A' }).eq('id', ofB.id)
  if ((await findRow(ofB.id))?.label !== ofB.label) leaks.push('A updates a row of B')

  await userA.client.from(TABLE).delete().eq('id', ofB.id)
  if (!(await findRow(ofB.id))) leaks.push('A deletes a row of B')

  const forged = { id: crypto.randomUUID(), user_id: userB.id, label: 'inserted by A' }
  await userA.client.from(TABLE).insert(forged)
  if (await findRow(forged.id)) leaks.push('A inserts a row owned by B')

  return leaks
}
