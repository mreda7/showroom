import { Client } from 'pg'
import { inject } from 'vitest'

/** A direct connection as `postgres`, which owns the tables and ignores RLS. Setup and checks only. */
export async function openDatabase(): Promise<Client> {
  const db = new Client({ connectionString: inject('stack').dbUrl })
  await db.connect()
  return db
}

/** Runs the callback in a transaction that is always rolled back: its objects never persist. */
export async function rollBackAfter<T>(db: Client, run: () => Promise<T>): Promise<T> {
  await db.query('begin')
  try {
    return await run()
  } finally {
    await db.query('rollback')
  }
}
