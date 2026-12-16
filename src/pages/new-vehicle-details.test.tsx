import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { clearDraft, type VehicleDetails, type VehicleDraft } from '@/lib/vehicle-draft'
import { creditRequests, credits, openSession, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'
import { stubPhotoBrowser } from '@/test/photos'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const USER_ID = 'fictitious-user'
const DRAFT_ID = '0b6f0c1e-58a4-4a37-9d43-0a4a8f6d2c11'
const PHOTO = {
  id: '00000000-0000-4000-8000-000000000001',
  path: `${USER_ID}/${DRAFT_ID}/00000000-0000-4000-8000-000000000001`,
}
const EMPTY_DETAILS: VehicleDetails = {
  makeModel: '',
  year: '',
  mileage: '',
  fuelGearbox: '',
  price: '',
  notes: '',
}
const DETAILS = '/vehicules/nouveau?etape=details'
const INTRO = 'Tout est facultatif — plus vous en dites, meilleure est l’annonce.'
const SOON = 'La génération sera bientôt disponible.'
const NO_CREDIT = 'Vous n’avez plus de pack disponible. Les formules payantes arrivent bientôt.'
const YEAR_ERROR = `Saisissez une année entre 1900 et ${new Date().getFullYear() + 1}.`
const MILEAGE_ERROR = 'Saisissez un kilométrage en chiffres, par exemple 68 000.'
const PRICE_ERROR = 'Saisissez un prix en euros, par exemple 17 990.'

const FIELDS = [
  ['Marque & Modèle', 'makeModel', 'Peugeot 308'],
  ['Année', 'year', '2019'],
  ['Kilométrage', 'mileage', '68 000 km'],
  ['Boîte / Carburant', 'fuelGearbox', 'Manuelle · Diesel'],
  ['Prix', 'price', '17 990 €'],
  ['Remarques rapides', 'notes', 'Première main, carnet d’entretien à jour'],
] as const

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

function storeDraft(values: Partial<VehicleDraft> = {}) {
  const draft: VehicleDraft = {
    version: 1,
    userId: USER_ID,
    draftId: DRAFT_ID,
    createdAt: Date.now(),
    photos: [PHOTO],
    decor: 'modern_showroom',
    maskPlate: true,
    details: EMPTY_DETAILS,
    ...values,
  }
  sessionStorage.setItem('vehicle-draft', JSON.stringify(draft))
}

const stored = () =>
  JSON.parse(sessionStorage.getItem('vehicle-draft') ?? 'null') as VehicleDraft | null

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const generate = () => screen.getByRole('button', { name: 'Générer le Pack Véhicule' })

function type(label: string, value: string) {
  fireEvent.change(field(label), { target: { value } })
}

function fillAll() {
  for (const [label, , value] of FIELDS) type(label, value)
}

function expectAllFilled() {
  for (const [label, , value] of FIELDS) expect(field(label)).toHaveValue(value)
}

/** Opens step 2, and waits for the read of the credits. */
async function openDetails() {
  const reads = creditRequests.length
  const router = open(DETAILS)
  await findTitle('Détails')
  await waitFor(() => {
    expect(creditRequests).toHaveLength(reads + 1)
  })
  return router
}

test('step 2 shows its link, intro, six optional fields, button and progress', async () => {
  storeDraft()
  await openDetails()

  expect(screen.getByRole('link', { name: 'Photos' })).toBeVisible()
  expect(screen.getByText(INTRO)).toBeVisible()
  expect(screen.getByText('Étape 2 sur 3')).toBeInTheDocument()
  for (const [label] of FIELDS) {
    expect(field(label)).toHaveValue('')
    expect(field(label)).not.toBeRequired()
    expect(field(label).placeholder).not.toBe('')
  }
  expect(field('Remarques rapides').tagName).toBe('TEXTAREA')
  for (const label of ['Année', 'Kilométrage', 'Prix']) {
    expect(field(label)).toHaveAttribute('inputmode', 'numeric')
  }
  expect(generate()).toBeEnabled()
})

test('every change is saved to the draft', async () => {
  storeDraft()
  await openDetails()

  fillAll()

  expect(stored()).toMatchObject({
    draftId: DRAFT_ID,
    photos: [PHOTO],
    details: Object.fromEntries(FIELDS.map(([, key, value]) => [key, value])),
  })
})

test('empty fields are valid: "Générer" says that the generation comes soon', async () => {
  storeDraft()
  await openDetails()

  fireEvent.click(generate())

  expect(await screen.findByRole('status')).toHaveTextContent(SOON)
  for (const [label] of FIELDS) expect(field(label)).not.toHaveAttribute('aria-invalid', 'true')
})

test('all filled and valid, "Générer" says that the generation comes soon', async () => {
  storeDraft()
  await openDetails()
  fillAll()

  fireEvent.click(generate())

  expect(await screen.findByRole('status')).toHaveTextContent(SOON)
})

test('invalid values are announced, and the first one gets the focus', async () => {
  storeDraft()
  await openDetails()
  type('Année', '1899')
  type('Kilométrage', '1 000 000')
  type('Prix', '17,5')

  fireEvent.click(generate())

  await waitFor(() => {
    expect(field('Année')).toHaveFocus()
  })
  expect(field('Année')).toHaveAttribute('aria-invalid', 'true')
  expect(field('Année')).toHaveAccessibleDescription(YEAR_ERROR)
  expect(field('Kilométrage')).toHaveAttribute('aria-invalid', 'true')
  expect(field('Kilométrage')).toHaveAccessibleDescription(MILEAGE_ERROR)
  expect(field('Prix')).toHaveAttribute('aria-invalid', 'true')
  expect(field('Prix')).toHaveAccessibleDescription(PRICE_ERROR)
  expect(screen.queryByText(SOON)).not.toBeInTheDocument()
})

test('only the filled invalid field is an error, and it gets the focus', async () => {
  storeDraft()
  await openDetails()
  type('Année', '2019')
  type('Prix', '0')

  fireEvent.click(generate())

  await waitFor(() => {
    expect(field('Prix')).toHaveFocus()
  })
  expect(field('Prix')).toHaveAccessibleDescription(PRICE_ERROR)
  expect(field('Année')).not.toHaveAttribute('aria-invalid', 'true')
  expect(field('Kilométrage')).not.toHaveAttribute('aria-invalid', 'true')

  type('Prix', '17 990')
  fireEvent.click(generate())

  expect(await screen.findByText(SOON)).toBeVisible()
  expect(field('Prix')).not.toHaveAttribute('aria-invalid', 'true')
})

test('no value is reported', async () => {
  storeDraft()
  await openDetails()
  fillAll()
  type('Prix', 'beaucoup')

  fireEvent.click(generate())

  await waitFor(() => {
    expect(field('Prix')).toHaveFocus()
  })
  expect(reportError).not.toHaveBeenCalled()
})

test('"Photos" goes back to step 1, and step 2 comes back as typed', async () => {
  storeDraft()
  await openDetails()
  fillAll()

  fireEvent.click(screen.getByRole('link', { name: 'Photos' }))
  await findTitle('Nouveau véhicule')
  const next = screen.getByRole('button', { name: 'Continuer' })
  await waitFor(() => {
    expect(next).toBeEnabled()
  })
  fireEvent.click(next)
  await findTitle('Détails')

  expectAllFilled()
})

test('after a reload, step 2 comes back as typed', async () => {
  storeDraft()
  await openDetails()
  fillAll()
  cleanup()

  await openDetails()

  expectAllFilled()
})

test('without credit, a notice says so and "Générer" is disabled', async () => {
  storeDraft()
  server.answerCredits(credits())
  await openDetails()

  expect(await screen.findByText(NO_CREDIT)).toBeVisible()
  expect(generate()).toBeDisabled()
  expect(generate()).toHaveAccessibleDescription(NO_CREDIT)
})

test('with an unreadable balance, no notice and "Générer" stays enabled', async () => {
  storeDraft()
  server.answerCredits({ status: 500, body: {} })
  await openDetails()

  expect(screen.queryByText(NO_CREDIT)).not.toBeInTheDocument()
  expect(generate()).toBeEnabled()
  fireEvent.click(generate())
  expect(await screen.findByText(SOON)).toBeVisible()
})

test('without an uploaded photo, step 2 is replaced with step 1', async () => {
  storeDraft({ photos: [] })
  const router = open(DETAILS)

  await findTitle('Nouveau véhicule')
  expect(router.state.location.search).toBe('')
  expect(router.state.historyAction).toBe('REPLACE')
})
