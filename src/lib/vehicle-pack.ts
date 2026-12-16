import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

import { reportError } from '@/lib/monitoring'
import { parseDetails } from '@/lib/vehicle-details'
import type { VehicleDraft } from '@/lib/vehicle-draft'

/** Long enough to load the image, short enough to be useless once copied. */
const SIGNED_URL_SECONDS = 60

const DAY = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/Paris',
})

/** The day of an instant of the server, in Paris: `16 décembre 2026`. */
export const formatDay = (instant: string) => DAY.format(new Date(instant))

/** The refusals of `generate-vehicle-pack` that the user can act on. */
export const START_REFUSALS = [
  'no_credit',
  'photo_limit',
  'unverified',
  'generation_unavailable',
  'rate_limited',
  'photos_mismatch',
  'foreign_path',
  'photos_gone',
] as const

export type StartRefusal = (typeof START_REFUSALS)[number]

export type StartAnswer =
  | { result: 'accepted'; vehicleId: string }
  | { result: StartRefusal }
  | { result: 'network' }
  /** `detail` holds only the status and the code of the function. */
  | { result: 'unexpected'; detail: string }

const CHANGED_PHOTOS = 'Vos photos ont changé. Revenez à l’étape 1.'

const MESSAGES: Record<Exclude<StartAnswer['result'], 'accepted'>, string> = {
  no_credit: 'Vous n’avez plus de crédit.',
  photo_limit: 'L’essai gratuit est limité à 4 photos.',
  unverified: 'Confirmez votre adresse email pour générer un pack.',
  generation_unavailable: 'La génération est momentanément indisponible. Réessayez plus tard.',
  rate_limited: 'Trop d’échecs aujourd’hui. Réessayez demain.',
  photos_mismatch: CHANGED_PHOTOS,
  foreign_path: CHANGED_PHOTOS,
  photos_gone: 'Les photos ne sont plus disponibles. Recommencez avec de nouvelles photos.',
  network: 'Connexion impossible. Vérifiez votre réseau puis réessayez.',
  unexpected: 'Une erreur est survenue. Réessayez.',
}

/** The message of a refused start. Only an unexpected answer is reported. */
export function explainStart(answer: Exclude<StartAnswer, { result: 'accepted' }>): string {
  if (answer.result === 'unexpected') reportError(new Error(`Unexpected answer: ${answer.detail}`))
  return MESSAGES[answer.result]
}

/** A first generation, keyed by its draft, or a new try of a failed vehicle. */
export type StartBody =
  | {
      idempotencyKey: string
      draftId: string
      photos: string[]
      specs: {
        year: number | null
        mileage: number | null
        fuel_gearbox: string | null
        price: number | null
        notes: string | null
      }
      makeModel: string | null
      decor: string
      maskPlate: boolean
    }
  | { idempotencyKey: string; retryOf: string }

/** The body of the first generation of a draft whose details are valid. */
export function firstPackBody(draft: VehicleDraft): StartBody {
  const { values } = parseDetails(draft.details)
  return {
    // The same draft gives the same vehicle: a lost answer can be sent again.
    idempotencyKey: draft.draftId,
    draftId: draft.draftId,
    photos: draft.photos.map(({ path }) => path),
    specs: {
      year: values.year,
      mileage: values.mileage,
      fuel_gearbox: values.fuelGearbox,
      price: values.price,
      notes: values.notes,
    },
    makeModel: values.makeModel,
    decor: draft.decor,
    maskPlate: draft.maskPlate,
  }
}

const isRefusal = (code: unknown): code is StartRefusal =>
  START_REFUSALS.includes(code as StartRefusal)

/**
 * Asks `generate-vehicle-pack` to start a pack. The function answers at once; the result is read from
 * the vehicle. For the user that the page asked: the function refuses another session.
 */
export async function startVehiclePack(
  client: SupabaseClient,
  body: StartBody,
  userId: string,
): Promise<StartAnswer> {
  const { data, error } = await client.functions.invoke<{ vehicleId?: unknown }>(
    'generate-vehicle-pack',
    { body, headers: { 'X-Garage-Owner': userId } },
  )
  if (error instanceof FunctionsFetchError) return { result: 'network' }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    const code = await response
      .json()
      .then((answer: unknown) => (answer as { error?: unknown } | null)?.error)
      .catch(() => undefined)
    if (isRefusal(code)) return { result: code }
    // The function answers only a code: no path, user or listing.
    const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)
    return { result: 'unexpected', detail: `pack ${response.status}${known ? ` ${code}` : ''}` }
  }
  if (error) return { result: 'unexpected', detail: 'pack relay' }
  return typeof data?.vehicleId === 'string'
    ? { result: 'accepted', vehicleId: data.vehicleId }
    : { result: 'unexpected', detail: 'pack without vehicle' }
}

export interface AdCopy {
  title: string
  hook: string
  bullets: string[]
  callToAction: string
}

export interface Vehicle {
  id: string
  title: string | null
  status: 'processing' | 'completed' | 'failed'
  /** Names in `raw-uploads`, in the order of the user. */
  originalPhotos: string[]
  /** Names in `showroom-outputs`, in the same order. */
  generatedPhotos: string[]
  adCopy: AdCopy | null
  photosExpireAt: string | null
}

interface VehicleRow {
  id: string
  title: string | null
  status: Vehicle['status']
  original_photos: string[]
  generated_photos: string[]
  ad_copy: { title: string; hook: string; bullets: string[]; call_to_action: string } | null
  photos_expire_at: string | null
}

/** `missing` also for the vehicle of another user: row level security hides it. */
export type VehicleRead = Vehicle | 'missing' | 'network' | 'unreadable'

/** The vehicle of this ID, as row level security lets the user read it. */
export async function readVehicle(client: SupabaseClient, id: string): Promise<VehicleRead> {
  // No retry: the page reads again on its own schedule.
  const { data, error, status } = await client
    .from('vehicles')
    .select('id,title,status,original_photos,generated_photos,ad_copy,photos_expire_at')
    .eq('id', id)
    .retry(false)
    .overrideTypes<VehicleRow[], { merge: false }>()
  // The client gives this status to a request without answer.
  if (error) return status === 0 ? 'network' : 'unreadable'
  const row = data[0]
  if (!row) return 'missing'
  const copy = row.ad_copy
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    originalPhotos: row.original_photos,
    generatedPhotos: row.generated_photos,
    adCopy: copy && {
      title: copy.title,
      hook: copy.hook,
      bullets: copy.bullets,
      callToAction: copy.call_to_action,
    },
    photosExpireAt: row.photos_expire_at,
  }
}

/** A short-lived address of a photo of the pack, or nothing. */
export async function signPackPhoto(
  client: SupabaseClient,
  bucket: 'raw-uploads' | 'showroom-outputs',
  path: string,
): Promise<string | undefined> {
  try {
    const { data } = await client.storage.from(bucket).createSignedUrl(path, SIGNED_URL_SECONDS)
    return data?.signedUrl ?? undefined
  } catch {
    return undefined
  }
}
