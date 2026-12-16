import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'
import ts from 'typescript'

import type { Account } from './accounts.ts'
import { stack } from './stack.ts'

/** A stored file, as `storage.objects` names it. */
export interface StoredFile {
  bucket_id: string
  name: string
}

export interface FoundVehicle {
  userId: string
  vehicleId: string
  /** Paths in `raw-uploads`. */
  originalPhotos: string[]
  /** Paths in `showroom-outputs`. */
  generatedPhotos: string[]
}

async function withDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  try {
    return await run(db)
  } finally {
    await db.end()
  }
}

/** The local-only secret of `supabase/config.jsonc`, public by design. */
function readCleanupSecret(): string {
  const path = fileURLToPath(new URL('../../../supabase/config.jsonc', import.meta.url))
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { edge_runtime?: { secrets?: Record<string, string> } }
  }
  const secret = config?.edge_runtime?.secrets?.RAW_UPLOADS_CLEANUP_SECRET
  if (!secret) throw new Error('supabase/config.jsonc has no local RAW_UPLOADS_CLEANUP_SECRET')
  return secret
}

/** Makes the photos of a vehicle expired, as 60 days would: it changes nothing else. */
export async function expirePhotos(vehicleId: string): Promise<void> {
  await withDb(async (db) => {
    const { rowCount } = await db.query(
      `update public.vehicles set photos_expire_at = now() - interval '1 minute' where id = $1`,
      [vehicleId],
    )
    if (rowCount !== 1) throw new Error('No vehicle with this id')
  })
}

/** Runs the scheduled job now, as pg_cron would. */
export async function runCleanup(): Promise<void> {
  const response = await fetch(`${stack.apiUrl}/functions/v1/raw-uploads-cleanup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Cleanup-Secret': readCleanupSecret() },
    body: '{}',
  })
  if (response.status !== 200) throw new Error(`The cleanup answered ${String(response.status)}`)
}

/** Every file of every bucket whose first folder is the user. */
export async function storedFiles(userId: string): Promise<StoredFile[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<StoredFile>(
      `select bucket_id, name from storage.objects
       where (storage.foldername(name))[1] = $1
       order by bucket_id, name`,
      [userId],
    )
    return rows
  })
}

/** The vehicle of a user by its title, with the paths of its photos. */
export async function findVehicle(email: string, title: string): Promise<FoundVehicle> {
  return withDb(async (db) => {
    const { rows } = await db.query<FoundVehicle>(
      `select v.user_id as "userId", v.id as "vehicleId",
              v.original_photos as "originalPhotos", v.generated_photos as "generatedPhotos"
       from public.vehicles v join auth.users u on u.id = v.user_id
       where u.email = $1 and v.title = $2`,
      [email, title],
    )
    if (rows.length !== 1) throw new Error(`${String(rows.length)} vehicles with this title`)
    return rows[0] as FoundVehicle
  })
}

/** Whether a vehicle row still exists. */
export async function vehicleExists(vehicleId: string): Promise<boolean> {
  return withDb(async (db) => {
    const { rowCount } = await db.query('select 1 from public.vehicles where id = $1', [vehicleId])
    return rowCount === 1
  })
}

/** The balance of `credit_balances`: 0 when the user has no row. */
export async function creditBalance(userId: string): Promise<number> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ balance: number }>(
      'select balance from public.credit_balances where user_id = $1',
      [userId],
    )
    return rows[0]?.balance ?? 0
  })
}

/** The ids of the credit ledger entries of a user. */
export async function ledgerEntryIds(userId: string): Promise<string[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      'select id from public.credit_ledger where user_id = $1 order by id',
      [userId],
    )
    return rows.map(({ id }) => id)
  })
}

/** The ledger entries with these ids, with their owner. */
export async function ledgerEntries(
  ids: string[],
): Promise<{ id: string; user_id: string | null }[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string; user_id: string | null }>(
      'select id, user_id from public.credit_ledger where id = any($1) order by id',
      [ids],
    )
    return rows
  })
}

/** The rows that still name the user, in the tables that the deletion of an account empties. */
export async function rowsOfUser(userId: string) {
  return withDb(async (db) => {
    const count = async (table: string, column: string) => {
      const { rows } = await db.query<{ count: number }>(
        `select count(*)::integer as count from ${table} where ${column} = $1`,
        [userId],
      )
      return rows[0]?.count ?? 0
    }
    return {
      users: await count('auth.users', 'id'),
      garageProfiles: await count('public.garage_profiles', 'user_id'),
      vehicles: await count('public.vehicles', 'user_id'),
    }
  })
}

/**
 * Whether the user may sign a URL for a file, with their own session: signs in on the Node side with
 * the publishable key, as the browser does. The secret key is not used.
 */
export async function canSign(
  { email, password }: Account,
  bucket: string,
  path: string,
): Promise<boolean> {
  const client = createClient(stack.apiUrl, stack.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { error: signInError } = await client.auth.signInWithPassword({ email, password })
  if (signInError) throw signInError
  try {
    const { data, error } = await client.storage.from(bucket).createSignedUrl(path, 60)
    return error === null && Boolean(data?.signedUrl)
  } finally {
    await client.auth.signOut({ scope: 'local' })
  }
}
