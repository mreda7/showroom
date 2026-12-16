import pg from 'pg'

/**
 * The Vault secrets that let the database call the worker of the local stack, as
 * `docs/environments.md` says. Without them, a pack answers `generation_unavailable`.
 */
const WORKER_SECRETS = {
  vehicle_pack_worker_url: 'http://api.supabase.internal:8000/functions/v1/vehicle-pack-task',
  // The value of `VEHICLE_PACK_TASK_SECRET` in `supabase/config.jsonc`: local only, public.
  vehicle_pack_worker_secret: 'local-only-vehicle-pack-task',
} as const

/** Creates the secrets of the local worker, or sets them back to their local values. */
export async function configureVehiclePackWorker(dbUrl: string): Promise<void> {
  const db = new pg.Client({ connectionString: dbUrl })
  await db.connect()
  try {
    for (const [name, value] of Object.entries(WORKER_SECRETS)) {
      const { rows } = await db.query<{ id: string }>(
        'select id from vault.secrets where name = $1',
        [name],
      )
      const id = rows[0]?.id
      if (id) await db.query('select vault.update_secret($1, $2)', [id, value])
      else await db.query('select vault.create_secret($1, $2)', [value, name])
    }
  } finally {
    await db.end()
  }
}
