/**
 * The vehicle that the user prepares, until the generation. It stays in this tab only: the paths of the
 * uploaded photos and the choices, never the bytes of a photo. Never reported (`monitoring/envelope.ts`).
 */

export const DRAFT_KEY = 'vehicle-draft'
/** The raw uploads are deleted after this time: a draft cannot outlive them. */
const LIFETIME_MS = 24 * 60 * 60 * 1000

export const DECORS = [
  { value: 'modern_showroom', label: 'Showroom Moderne' },
  { value: 'bright_studio', label: 'Studio Clair' },
  { value: 'clean_outdoor', label: 'Parking Propre' },
] as const

export type Decor = (typeof DECORS)[number]['value']

/** The fields of step 2, as typed. */
export interface VehicleDetails {
  makeModel: string
  year: string
  mileage: string
  fuelGearbox: string
  price: string
  notes: string
}

/** The suggestion of make and model from the first photo: requested once per draft. */
export interface Prefill {
  status: 'requested' | 'done'
  /** The value put in an empty field; the field shows it as a suggestion until edited. */
  suggested?: string
  /** The user edited "Marque & Modèle": a later suggestion is discarded. */
  touched: boolean
}

export interface VehicleDraft {
  version: 1
  userId: string
  /** Also the key of the uploads and of the generation. */
  draftId: string
  /** In milliseconds since the epoch. */
  createdAt: number
  /** The uploaded photos only. */
  photos: { id: string; path: string }[]
  decor: Decor
  maskPlate: boolean
  details: VehicleDetails
  /** Absent until step 2 asks for a suggestion. */
  prefill?: Prefill
}

/** Values to merge into the draft, or a function of the latest draft that gives them. */
export type DraftChange = Partial<VehicleDraft> | ((draft: VehicleDraft) => Partial<VehicleDraft>)

const EMPTY_DETAILS: VehicleDetails = {
  makeModel: '',
  year: '',
  mileage: '',
  fuelGearbox: '',
  price: '',
  notes: '',
}

/** Only when the browser forbids the storage. */
let inMemory: VehicleDraft | undefined

/** A browser may forbid the storage: the draft then lives in memory, as long as the page. */
function withStorage<T>(action: (storage: Storage) => T): T | undefined {
  try {
    return action(sessionStorage)
  } catch {
    return undefined
  }
}

const isString = (value: unknown): value is string => typeof value === 'string'

function isPrefill(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null) return false
  const prefill = value as Partial<Record<keyof Prefill, unknown>>
  return (
    (prefill.status === 'requested' || prefill.status === 'done') &&
    (prefill.suggested === undefined || isString(prefill.suggested)) &&
    typeof prefill.touched === 'boolean'
  )
}

function isDraft(value: unknown): value is VehicleDraft {
  if (typeof value !== 'object' || value === null) return false
  const draft = value as Partial<Record<keyof VehicleDraft, unknown>>
  const details = draft.details as Partial<Record<keyof VehicleDetails, unknown>> | undefined
  return (
    draft.version === 1 &&
    isString(draft.userId) &&
    isString(draft.draftId) &&
    typeof draft.createdAt === 'number' &&
    Array.isArray(draft.photos) &&
    draft.photos.every(
      (photo: unknown) =>
        typeof photo === 'object' &&
        photo !== null &&
        isString((photo as { id?: unknown }).id) &&
        isString((photo as { path?: unknown }).path),
    ) &&
    DECORS.some(({ value }) => value === draft.decor) &&
    typeof draft.maskPlate === 'boolean' &&
    typeof details === 'object' &&
    details !== null &&
    Object.keys(EMPTY_DETAILS).every((key) => isString(details[key as keyof VehicleDetails])) &&
    isPrefill(draft.prefill)
  )
}

function readDraft(): VehicleDraft | undefined {
  if (inMemory) return inMemory
  const text = withStorage((storage) => storage.getItem(DRAFT_KEY))
  if (!text) return undefined
  try {
    const draft: unknown = JSON.parse(text)
    return isDraft(draft) ? draft : undefined
  } catch {
    return undefined
  }
}

export function saveDraft(draft: VehicleDraft): void {
  const isStored = withStorage((storage) => {
    storage.setItem(DRAFT_KEY, JSON.stringify(draft))
    return true
  })
  inMemory = isStored ? undefined : draft
}

/** The draft of this user, or a new one: the draft of another user, or a too old one, is discarded. */
export function openDraft(userId: string, now = Date.now()): VehicleDraft {
  const draft = readDraft()
  if (draft && draft.userId === userId && now - draft.createdAt <= LIFETIME_MS) return draft
  const created: VehicleDraft = {
    version: 1,
    userId,
    draftId: crypto.randomUUID(),
    createdAt: now,
    photos: [],
    decor: 'modern_showroom',
    maskPlate: true,
    details: EMPTY_DETAILS,
  }
  saveDraft(created)
  return created
}

/** False once the draft is cleared or replaced: a late answer must not write it back. */
export function isDraftOpen(draftId: string): boolean {
  return readDraft()?.draftId === draftId
}

/** At sign-out: the next user of this tab must not see it. */
export function clearDraft(): void {
  inMemory = undefined
  withStorage((storage) => {
    storage.removeItem(DRAFT_KEY)
  })
}
