import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { supabase } from '@/lib/supabase'
import { clearDraft, type VehicleDraft } from '@/lib/vehicle-draft'
import {
  creditRequests,
  credits,
  openSession,
  rawSignRequests,
  startAuthServer,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'
import { jpeg, stubPhotoBrowser } from '@/test/photos'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const USER_ID = 'fictitious-user'
const DRAFT_ID = '0b6f0c1e-58a4-4a37-9d43-0a4a8f6d2c11'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DAY_MS = 24 * 60 * 60 * 1000
const PLATE_HELP = 'Sans logo, le nom du garage est utilisé.'
const OFFLINE =
  'Vous êtes hors ligne. Les photos seront envoyées quand vous réessaierez, une fois connecté.'
const FAILED_HINT = 'Réessayez ou retirez la photo en échec.'
const FORMAT = 'Format non pris en charge. Choisissez une photo JPEG, PNG ou WebP.'
const EMPTY_DETAILS = {
  makeModel: '',
  year: '',
  mileage: '',
  fuelGearbox: '',
  price: '',
  notes: '',
}

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
  stubPhotoBrowser()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
  clearDraft()
})

const photoId = (index: number) => `00000000-0000-4000-8000-00000000000${index}`
const photoPath = (index: number) => `${USER_ID}/${DRAFT_ID}/${photoId(index)}`
const storedPhotos = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: photoId(index + 1),
    path: photoPath(index + 1),
  }))

function storeDraft(values: Partial<VehicleDraft> = {}) {
  const draft: VehicleDraft = {
    version: 1,
    userId: USER_ID,
    draftId: DRAFT_ID,
    createdAt: Date.now(),
    photos: [],
    decor: 'modern_showroom',
    maskPlate: true,
    details: EMPTY_DETAILS,
    ...values,
  }
  sessionStorage.setItem('vehicle-draft', JSON.stringify(draft))
}

const stored = () =>
  JSON.parse(sessionStorage.getItem('vehicle-draft') ?? 'null') as VehicleDraft | null

const next = () => screen.getByRole('button', { name: 'Continuer' })
const decor = (name: string) =>
  within(screen.getByRole('radiogroup', { name: 'Décor' })).getByRole('radio', { name })
const plate = () => screen.getByRole('switch', { name: 'Masquer la plaque avec mon logo' })
const tiles = () => screen.queryAllByRole('img', { name: /^Photo \d+$/ })
const galleryInput = () =>
  screen.getByLabelText<HTMLInputElement>('Choisir des photos dans la galerie')

function choose(...files: File[]) {
  fireEvent.change(galleryInput(), { target: { files } })
}

/** Opens step 1, and waits for the limit that the credits give. */
async function openStepOne(limit: 4 | 6 = 4, count = 0) {
  const reads = creditRequests.length
  const router = open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')
  expect(await screen.findByText(`${count}/${limit} photos`)).toBeVisible()
  await waitFor(() => {
    expect(creditRequests).toHaveLength(reads + 1)
  })
  return router
}

function setOnline(isOnline: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline)
}

test('a trial credit allows 4 photos', async () => {
  server.answerCredits(credits({ trial: 1 }))
  await openStepOne(4)

  expect(screen.getByText('1 à 4 photos du véhicule.')).toBeVisible()
})

test.each([
  ['a subscription credit', credits({ subscription: 2 })],
  ['a purchase credit', credits({ purchase: 1, trial: 1 })],
  ['no credit', credits()],
])('%s allows 6 photos', async (_, answer) => {
  server.answerCredits(answer)
  await openStepOne(6)

  expect(screen.getByText('1 à 6 photos du véhicule.')).toBeVisible()
})

test('an unreadable balance allows 4 photos, until a read succeeds when the network is back', async () => {
  server.answerCredits({ status: 500, body: {} })
  await openStepOne(4)

  server.answerCredits(credits({ subscription: 1 }))
  act(() => {
    window.dispatchEvent(new Event('online'))
  })

  expect(await screen.findByText('0/6 photos')).toBeVisible()
  expect(screen.getByText('1 à 6 photos du véhicule.')).toBeVisible()
  expect(creditRequests).toHaveLength(2)
})

test('step 1 shows its progress, and starts a draft with the defaults', async () => {
  await openStepOne()

  expect(screen.getByText('Étape 1 sur 3')).toBeInTheDocument()
  expect(decor('Showroom Moderne')).toBeChecked()
  expect(decor('Studio Clair')).not.toBeChecked()
  expect(decor('Parking Propre')).not.toBeChecked()
  expect(plate()).toBeChecked()
  expect(plate()).toHaveAccessibleDescription(PLATE_HELP)
  expect(stored()).toEqual({
    version: 1,
    userId: USER_ID,
    draftId: expect.stringMatching(UUID) as string,
    createdAt: expect.any(Number) as number,
    photos: [],
    decor: 'modern_showroom',
    maskPlate: true,
    details: EMPTY_DETAILS,
  })
})

test('the decor is picked with the arrow keys, and the plate option is turned off', async () => {
  await openStepOne()

  decor('Showroom Moderne').focus()
  fireEvent.keyDown(decor('Showroom Moderne'), { key: 'ArrowDown' })
  fireEvent.keyDown(decor('Studio Clair'), { key: 'ArrowDown' })
  await waitFor(() => {
    expect(decor('Parking Propre')).toBeChecked()
  })
  expect(decor('Parking Propre')).toHaveFocus()
  fireEvent.click(plate())

  expect(plate()).not.toBeChecked()
  expect(stored()).toMatchObject({ decor: 'clean_outdoor', maskPlate: false })
})

test('the decor is picked with a click', async () => {
  await openStepOne()

  fireEvent.click(decor('Studio Clair'))

  expect(decor('Studio Clair')).toBeChecked()
  expect(decor('Showroom Moderne')).not.toBeChecked()
  expect(stored()?.decor).toBe('bright_studio')
})

test('without a photo, "Continuer" is disabled and says why', async () => {
  await openStepOne()

  expect(next()).toBeDisabled()
  expect(next()).toHaveAccessibleDescription('Ajoutez au moins une photo.')
  expect(screen.getByText('Ajoutez au moins une photo.')).toBeVisible()
})

test('during an upload, "Continuer" waits', async () => {
  server.answerRawUploads('pending')
  await openStepOne()

  choose(jpeg())

  expect(await screen.findByText('Envoi…')).toBeVisible()
  expect(screen.getByText('1/4 photos')).toBeVisible()
  expect(next()).toBeDisabled()
  expect(next()).toHaveAccessibleDescription('Attendez la fin de l’envoi des photos.')
})

test('with a failed upload, "Continuer" is disabled until the photo is removed', async () => {
  server.answerRawUploads({ status: 503, body: {} })
  await openStepOne()

  choose(jpeg('first.jpg'), jpeg('second.jpg'))

  expect(await screen.findByText('Échec de l’envoi')).toBeVisible()
  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(next()).toBeDisabled()
  expect(next()).toHaveAccessibleDescription(FAILED_HINT)
  expect(screen.getByText(FAILED_HINT)).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 1' }))

  expect(next()).toBeEnabled()
  expect(stored()?.photos).toEqual([
    { id: expect.stringMatching(UUID) as string, path: expect.any(String) as string },
  ])
})

test('an unsupported file is refused, and "Continuer" stays disabled', async () => {
  await openStepOne()

  choose(new File([new Uint8Array([1, 2, 3, 4])], 'notes.txt', { type: 'text/plain' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(FORMAT)
  expect(screen.getByText('0/4 photos')).toBeVisible()
  expect(next()).toBeDisabled()
})

test('a photo can be removed, and the draft forgets it', async () => {
  await openStepOne()

  choose(jpeg())
  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(next()).toBeEnabled()
  expect(stored()?.photos).toHaveLength(1)

  fireEvent.click(screen.getByRole('button', { name: 'Retirer la photo 1' }))

  expect(tiles()).toHaveLength(0)
  expect(next()).toBeDisabled()
  expect(stored()?.photos).toEqual([])
})

test.each([4, 6] as const)('with %i photos, the limit is reached', async (limit) => {
  server.answerCredits(credits(limit === 4 ? { trial: 1 } : { subscription: 1 }))
  storeDraft({ photos: storedPhotos(limit) })
  await openStepOne(limit, limit)

  await waitFor(() => {
    expect(tiles()).toHaveLength(limit)
  })
  expect(screen.getByText(`Limite de ${limit} photos atteinte.`)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Galerie' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Caméra' })).toBeDisabled()
  expect(next()).toBeEnabled()
})

test('"Continuer" opens step 2 and moves the focus to its heading', async () => {
  storeDraft({ photos: storedPhotos(1) })
  const router = await openStepOne(4, 1)
  await waitFor(() => {
    expect(next()).toBeEnabled()
  })

  fireEvent.click(next())

  const heading = await findTitle('Détails')
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(router.state.location.search).toBe('?etape=details')
  await waitFor(() => {
    expect(heading).toHaveFocus()
  })
  expect(screen.getByText('Étape 2 sur 3')).toBeInTheDocument()
  expect(
    screen
      .getByRole('navigation', { name: 'Navigation principale' })
      .querySelector('[aria-current="page"]'),
  ).toHaveTextContent('Nouveau véhicule')

  fireEvent.click(screen.getByRole('link', { name: 'Photos' }))

  const first = await findTitle('Nouveau véhicule')
  await waitFor(() => {
    expect(first).toHaveFocus()
  })
  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
})

test('offline, a banner says that the photos wait for the network', async () => {
  setOnline(false)
  open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')

  expect(screen.getByText(OFFLINE)).toBeVisible()
  expect(screen.getByText(OFFLINE).closest('[role="status"]')).not.toBeNull()

  setOnline(true)
  act(() => {
    window.dispatchEvent(new Event('online'))
  })
  expect(screen.queryByText(OFFLINE)).not.toBeInTheDocument()
})

test('the banner shows when the network goes away', async () => {
  await openStepOne()
  expect(screen.queryByText(OFFLINE)).not.toBeInTheDocument()

  setOnline(false)
  act(() => {
    window.dispatchEvent(new Event('offline'))
  })

  expect(screen.getByText(OFFLINE).closest('[role="status"]')).not.toBeNull()
})

test('the draft comes back after the page is opened again, with signed thumbnails', async () => {
  await openStepOne()
  choose(jpeg())
  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  fireEvent.click(decor('Parking Propre'))
  fireEvent.click(plate())
  const draftId = stored()?.draftId
  const path = stored()?.photos[0]?.path ?? ''
  cleanup()

  await openStepOne(4, 1)

  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(tiles()[0]?.getAttribute('src')).toContain(
    `/storage/v1/object/sign/raw-uploads/${path}?token=`,
  )
  expect(rawSignRequests).toEqual([{ path, expiresIn: 60 }])
  expect(decor('Parking Propre')).toBeChecked()
  expect(plate()).not.toBeChecked()
  expect(next()).toBeEnabled()
  expect(stored()?.draftId).toBe(draftId)
})

test('the details of step 2 are kept when step 1 changes', async () => {
  const details = { ...EMPTY_DETAILS, makeModel: 'Peugeot 308', price: '17990' }
  storeDraft({ details })
  await openStepOne()

  fireEvent.click(decor('Studio Clair'))

  expect(stored()).toMatchObject({ draftId: DRAFT_ID, decor: 'bright_studio', details })
})

test('a restored photo whose file is gone is dropped', async () => {
  storeDraft({ photos: storedPhotos(2) })
  server.forgetRawObject(photoPath(1))
  await openStepOne(4, 1)

  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(stored()?.photos).toEqual([{ id: photoId(2), path: photoPath(2) }])
  expect(screen.getByText('Une photo n’existe plus, ajoutez-la de nouveau.')).toBeVisible()
})

test('a restored photo that Storage cannot sign for now is kept, with a retry', async () => {
  storeDraft({ photos: storedPhotos(2) })
  server.answerNextRawSign({ status: 500, body: { statusCode: '500', message: 'Internal' } })
  open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')

  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de récupérer vos photos.')
  expect(next()).toBeDisabled()
  expect(stored()?.photos).toEqual(storedPhotos(2))

  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))

  await waitFor(() => {
    expect(tiles()).toHaveLength(2)
  })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(stored()?.photos).toEqual(storedPhotos(2))
  expect(next()).toBeEnabled()
})

test('after a failed restore, the network coming back restores the photos and enables "Continuer"', async () => {
  storeDraft({ photos: storedPhotos(1) })
  server.answerNextRawSign({ status: 500, body: { statusCode: '500', message: 'Internal' } })
  open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de récupérer vos photos.')

  setOnline(false)
  act(() => {
    window.dispatchEvent(new Event('offline'))
  })
  setOnline(true)
  act(() => {
    window.dispatchEvent(new Event('online'))
  })

  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(next()).toBeEnabled()
})

test('offline, the restored photos wait for the network', async () => {
  storeDraft({ photos: storedPhotos(1) })
  setOnline(false)
  open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')

  expect(screen.getByText('Récupération des photos…')).toBeVisible()
  expect(next()).toBeDisabled()
  expect(rawSignRequests).toEqual([])

  setOnline(true)
  act(() => {
    window.dispatchEvent(new Event('online'))
  })

  await waitFor(() => {
    expect(tiles()).toHaveLength(1)
  })
  expect(stored()?.photos).toEqual(storedPhotos(1))
})

test('the draft of another user is discarded', async () => {
  storeDraft({ userId: 'another-user', photos: storedPhotos(2), decor: 'clean_outdoor' })
  await openStepOne()

  expect(tiles()).toHaveLength(0)
  expect(decor('Showroom Moderne')).toBeChecked()
  expect(rawSignRequests).toEqual([])
  expect(stored()).toMatchObject({ userId: USER_ID, photos: [], decor: 'modern_showroom' })
  expect(stored()?.draftId).not.toBe(DRAFT_ID)
})

test('a draft older than 24 hours is discarded', async () => {
  storeDraft({ createdAt: Date.now() - DAY_MS - 1000, photos: storedPhotos(1) })
  await openStepOne()

  expect(tiles()).toHaveLength(0)
  expect(stored()?.draftId).not.toBe(DRAFT_ID)
  expect(stored()?.photos).toEqual([])
})

test('when the browser forbids the storage, the draft lives in memory', async () => {
  const refuse = () => {
    throw new DOMException('Forbidden', 'SecurityError')
  }
  vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
  await openStepOne()
  fireEvent.click(decor('Parking Propre'))
  fireEvent.click(plate())
  cleanup()

  await openStepOne()

  expect(decor('Parking Propre')).toBeChecked()
  expect(plate()).not.toBeChecked()
})

test('signing out clears the draft', async () => {
  storeDraft({ photos: storedPhotos(1) })
  const router = await openStepOne(4, 1)

  await act(() => supabase.auth.signOut())

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/connexion')
  })
  expect(stored()).toBeNull()
})
