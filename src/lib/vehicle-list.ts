import type { SupabaseClient } from '@supabase/supabase-js'

import { readFailure, type OnRefused } from '@/lib/credits'
import { isPhotoExpired } from '@/lib/photo-expiry'

export const PAGE_SIZE = 20
/** Long enough to load the image, short enough to be useless once copied. */
const SIGNED_URL_SECONDS = 60
const OUTPUTS = 'showroom-outputs'

type Status = 'processing' | 'completed' | 'failed'

interface ListRow {
  id: string
  title: string | null
  status: Status
  created_at: string
  generated_photos: string[]
  photos_expire_at: string | null
}

export interface VehicleSummary {
  id: string
  title: string | null
  status: Status
  label: string
  /** The raw instant of the server, with its microseconds. */
  createdAt: string
  /** Set only when the outputs can be read. */
  thumbnailPath: string | null
}

/** The last vehicle shown: the next page starts after it. */
export interface Cursor {
  createdAt: string
  id: string
}

export interface VehiclePage {
  vehicles: VehicleSummary[]
  next?: Cursor
}

const LABELS: Record<Status, string> = {
  processing: 'En cours',
  completed: 'Terminé',
  failed: 'Échoué',
}

/**
 * The status label and the thumbnail of a row: Storage serves the outputs of completed vehicles only,
 * until their photos expire.
 */
export function summarize(row: ListRow, now = new Date()): VehicleSummary {
  const isExpired = row.status === 'completed' && isPhotoExpired(row.photos_expire_at, now)
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    label: isExpired ? 'Photos expirées' : LABELS[row.status],
    createdAt: row.created_at,
    thumbnailPath:
      row.status === 'completed' && !isExpired ? (row.generated_photos[0] ?? null) : null,
  }
}

/** The rows older than the cursor, in the order of the list. */
export const afterCursor = ({ createdAt, id }: Cursor) =>
  `created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${id})`

/** A page of the vehicles of the signed-in user, newest first. Row level security picks the rows. */
export async function readVehicles(
  client: SupabaseClient,
  after?: Cursor,
  onRefused?: OnRefused,
): Promise<VehiclePage | 'network' | 'unreadable'> {
  // Never the specs, the listing or the uploads: the list does not show them.
  let query = client
    .from('vehicles')
    .select('id,title,status,created_at,generated_photos,photos_expire_at')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(PAGE_SIZE + 1)
  if (after) query = query.or(afterCursor(after))
  // No retry: the list offers to read again.
  const { data, error, status } = await query
    .retry(false)
    .overrideTypes<ListRow[], { merge: false }>()
  if (error) return readFailure(status, error.code, onRefused)
  const now = new Date()
  const vehicles = data.slice(0, PAGE_SIZE).map((row) => summarize(row, now))
  const last = vehicles.at(-1)
  return data.length > PAGE_SIZE && last
    ? { vehicles, next: { createdAt: last.createdAt, id: last.id } }
    : { vehicles }
}

/** Short-lived addresses of thumbnails, in one request, by path. A failure gives none. */
export async function signThumbnails(
  client: SupabaseClient,
  paths: string[],
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map()
  try {
    const { data } = await client.storage.from(OUTPUTS).createSignedUrls(paths, SIGNED_URL_SECONDS)
    return new Map(
      (data ?? []).flatMap(({ path, signedUrl }) => (path && signedUrl ? [[path, signedUrl]] : [])),
    )
  } catch {
    return new Map()
  }
}
