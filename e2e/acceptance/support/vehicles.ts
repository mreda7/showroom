import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { test as withAccounts } from './accounts.ts'
import { stack } from './stack.ts'
import { PHOTOS } from './vehicle-draft.ts'

const DAY = 24 * 60 * 60 * 1000

/** How long the generated photos of a completed vehicle stay available. */
const PHOTO_RETENTION_DAYS = 60

const BUCKETS = ['raw-uploads', 'showroom-outputs'] as const

/** An invented listing: no real person, plate or contact. */
const AD_COPY = {
  title: 'Citadine récente, entretien suivi',
  hook: 'Une voiture de test, prête à partir.',
  bullets: ['Première main', 'Carnet à jour', 'Climatisation'],
  call_to_action: 'Contactez-nous pour l’essayer.',
}

export interface VehicleSeed {
  /** The owner, a user of `accounts.register()`. */
  email: string
  title: string
  status: 'completed' | 'failed'
  createdAt: Date
  /** Uses one credit of the owner for this vehicle, as a generation does. */
  debit?: boolean
}

export interface Vehicles {
  /** Writes a past vehicle with the service role, with one original and, once completed, one output. */
  seed: (vehicle: VehicleSeed) => Promise<{ id: string }>
}

function adminClient() {
  return createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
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

async function userIdOf(db: Client, email: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>('select id from auth.users where email = $1', [
    email,
  ])
  if (!rows[0]) throw new Error('No user with this address')
  return rows[0].id
}

async function upload(bucket: (typeof BUCKETS)[number], path: string) {
  const photo = PHOTOS[0]
  if (!photo) throw new Error('No test photo')
  const { error } = await adminClient()
    .storage.from(bucket)
    .upload(path, photo.buffer, { contentType: photo.mimeType })
  if (error) throw error
}

/** Removes every object under `<user_id>/` of a bucket, at any depth. */
async function removeObjects(bucket: (typeof BUCKETS)[number], userId: string) {
  const storage = adminClient().storage.from(bucket)
  const files: string[] = []
  const walk = async (path: string) => {
    const { data, error } = await storage.list(path, { limit: 1000 })
    if (error) throw error
    for (const entry of data) {
      // A folder has no id in the listing of Storage.
      if (entry.id === null) await walk(`${path}/${entry.name}`)
      else files.push(`${path}/${entry.name}`)
    }
  }
  await walk(userId)
  if (files.length === 0) return
  const { error } = await storage.remove(files)
  if (error) throw error
}

/** The number of entries of the credit ledger of a user. */
export async function ledgerEntryCount(email: string): Promise<number> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ count: number }>(
      'select count(*)::integer as count from public.credit_ledger where user_id = $1',
      [await userIdOf(db, email)],
    )
    return rows[0]?.count ?? 0
  })
}

/**
 * Adds `vehicles`, which seeds past vehicles on the Node side only: the secret key and the database
 * URL never reach the page. It depends on `accounts`, so it removes its rows and files first.
 */
export const test = withAccounts.extend<{ vehicles: Vehicles }>({
  // `accounts` is listed so that this fixture is torn down before it.
  vehicles: async ({ accounts }, use) => {
    void accounts
    const vehicleIds: string[] = []
    const userIds = new Set<string>()

    const seed = async ({ email, title, status, createdAt, debit = false }: VehicleSeed) =>
      withDb(async (db) => {
        const userId = await userIdOf(db, email)
        userIds.add(userId)
        const id = crypto.randomUUID()
        const key = crypto.randomUUID()
        const original = `${userId}/${key}/0.jpg`
        const output = `${userId}/${id}/0.jpg`
        const completed = status === 'completed'

        await upload('raw-uploads', original)
        if (completed) await upload('showroom-outputs', output)

        // Not `processing`: the trigger that dispatches the tasks of a generation does not run.
        await db.query(
          `insert into public.vehicles
             (id, user_id, idempotency_key, title, specs, showroom_preset, mask_plate,
              original_photos, generated_photos, ad_copy, status, created_at, photos_expire_at)
           values ($1, $2, $3, $4, '{}', 'modern_showroom', true, $5, $6, $7, $8, $9, $10)`,
          [
            id,
            userId,
            key,
            title,
            [original],
            completed ? [output] : [],
            completed ? AD_COPY : null,
            status,
            createdAt,
            completed ? new Date(createdAt.getTime() + PHOTO_RETENTION_DAYS * DAY) : null,
          ],
        )
        vehicleIds.push(id)

        if (debit) await db.query('select public.debit_credit($1, $2, 1)', [userId, id])
        return { id }
      })

    await use({ seed })

    await withDb((db) => db.query('delete from public.vehicles where id = any($1)', [vehicleIds]))
    for (const userId of userIds) {
      for (const bucket of BUCKETS) await removeObjects(bucket, userId)
    }
  },
})

/** A date `days` days before now. */
export function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY)
}
