import { afterEach, expect, test, vi } from 'vitest'

import { clearDraft, DRAFT_KEY, openDraft, saveDraft, type VehicleDraft } from '@/lib/vehicle-draft'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const USER_ID = 'fictitious-user'
const NOW = Date.UTC(2026, 11, 15, 10)
const DAY_MS = 24 * 60 * 60 * 1000

afterEach(() => {
  vi.unstubAllGlobals()
  clearDraft()
})

const stored = () => JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null') as VehicleDraft | null

const DETAILS = {
  makeModel: 'Peugeot 308',
  year: '2020',
  mileage: '68000',
  fuelGearbox: 'Automatique, Diesel',
  price: '17990',
  notes: 'Première main.',
}

test('without a draft, it starts one and keeps it in the tab', () => {
  const draft = openDraft(USER_ID, NOW)

  expect(draft).toEqual({
    version: 1,
    userId: USER_ID,
    draftId: expect.stringMatching(UUID) as string,
    createdAt: NOW,
    photos: [],
    decor: 'modern_showroom',
    maskPlate: true,
    details: { makeModel: '', year: '', mileage: '', fuelGearbox: '', price: '', notes: '' },
  })
  expect(stored()).toEqual(draft)
})

test('a saved draft comes back as it was, details included', () => {
  const draft: VehicleDraft = {
    ...openDraft(USER_ID, NOW),
    photos: [{ id: 'photo-1', path: `${USER_ID}/draft/photo-1` }],
    decor: 'clean_outdoor',
    maskPlate: false,
    details: DETAILS,
  }
  saveDraft(draft)

  expect(openDraft(USER_ID, NOW + 1000)).toEqual(draft)
})

test('a saved draft comes back with its pre-fill', () => {
  const draft: VehicleDraft = {
    ...openDraft(USER_ID, NOW),
    prefill: { status: 'done', suggested: 'Peugeot 308', touched: false },
  }
  saveDraft(draft)

  expect(openDraft(USER_ID, NOW + 1000)).toEqual(draft)
})

test('the draft of another user is discarded', () => {
  const theirs = openDraft('another-user', NOW)

  const mine = openDraft(USER_ID, NOW)

  expect(mine.draftId).not.toBe(theirs.draftId)
  expect(mine.userId).toBe(USER_ID)
  expect(stored()).toEqual(mine)
})

test('a draft older than 24 hours is discarded', () => {
  const old = openDraft(USER_ID, NOW)

  expect(openDraft(USER_ID, NOW + DAY_MS).draftId).toBe(old.draftId)
  const next = openDraft(USER_ID, NOW + DAY_MS + 1)
  expect(next.draftId).not.toBe(old.draftId)
  expect(next.createdAt).toBe(NOW + DAY_MS + 1)
})

test('a broken draft is discarded', () => {
  sessionStorage.setItem(DRAFT_KEY, '{"version":1,"userId":"fictitious-user"')

  expect(openDraft(USER_ID, NOW).photos).toEqual([])
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...stored(), decor: 'beach' }))
  expect(openDraft(USER_ID, NOW).decor).toBe('modern_showroom')
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...stored(), prefill: { status: 'late' } }))
  expect(openDraft(USER_ID, NOW).prefill).toBeUndefined()
})

test('clearing removes the draft', () => {
  const draft = openDraft(USER_ID, NOW)

  clearDraft()

  expect(stored()).toBeNull()
  expect(openDraft(USER_ID, NOW).draftId).not.toBe(draft.draftId)
})

test('when the browser forbids the storage, the draft lives in memory', () => {
  const refuse = () => {
    throw new DOMException('Forbidden', 'SecurityError')
  }
  vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
  const draft = { ...openDraft(USER_ID, NOW), decor: 'bright_studio' as const }

  saveDraft(draft)

  expect(openDraft(USER_ID, NOW)).toEqual(draft)
  clearDraft()
  expect(openDraft(USER_ID, NOW).draftId).not.toBe(draft.draftId)
})
