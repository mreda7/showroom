import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { clearDraft, type VehicleDetails, type VehicleDraft } from '@/lib/vehicle-draft'
import {
  creditRequests,
  credits,
  openSession,
  packRequests,
  prefillRequests,
  VEHICLE_ID,
  startAuthServer,
  suggestion,
} from '@/test/auth-server'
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
const SECOND_PHOTO = {
  id: '00000000-0000-4000-8000-000000000002',
  path: `${USER_ID}/${DRAFT_ID}/00000000-0000-4000-8000-000000000002`,
}
const DETAILS = '/vehicules/nouveau?etape=details'
const ANALYSING = 'Analyse de la photo…'
const SUGGESTED = 'Suggéré, à vérifier'
const INTRO = 'Tout est facultatif — plus vous en dites, meilleure est l’annonce.'
const NO_CREDIT = 'Vous n’avez plus de pack disponible. Les formules payantes arrivent bientôt.'
const NO_CREDIT_NOTICE = 'Vous n’avez plus de pack disponible.'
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
  vi.useRealTimers()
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

test('empty fields are valid: "Générer" starts the generation', async () => {
  storeDraft()
  await openDetails()

  fireEvent.click(generate())

  await findTitle('Résultat')
  expect(packRequests[0]?.body).toMatchObject({
    makeModel: null,
    specs: { year: null, mileage: null, fuel_gearbox: null, price: null, notes: null },
  })
})

test('all filled and valid, "Générer" starts the generation', async () => {
  storeDraft()
  await openDetails()
  fillAll()

  fireEvent.click(generate())

  await findTitle('Résultat')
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
  expect(packRequests).toHaveLength(0)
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

  await findTitle('Résultat')
  expect(packRequests[0]?.body.specs).toMatchObject({ year: 2019, price: 17_990 })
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

test('without credit, "Générer" opens the offers and keeps the draft', async () => {
  storeDraft({ photos: [PHOTO, SECOND_PHOTO] })
  server.answerCredits(credits())
  const router = await openDetails()
  await screen.findByText(NO_CREDIT_NOTICE)
  fillAll()
  const before = sessionStorage.getItem('vehicle-draft')

  fireEvent.click(generate())

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/offres')
  })
  expect(sessionStorage.getItem('vehicle-draft')).toBe(before)
  expect(packRequests).toHaveLength(0)
})

test('without credit, invalid details are explained before the offers open', async () => {
  storeDraft()
  server.answerCredits(credits())
  const router = await openDetails()
  await screen.findByText(NO_CREDIT_NOTICE)
  type('Année', '19')

  fireEvent.click(generate())

  expect(await screen.findByText(YEAR_ERROR)).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(stored()?.details.year).toBe('19')
})

test('a "no_credit" answer opens the offers and keeps the draft', async () => {
  storeDraft()
  server.answerPack({ status: 402, body: { error: 'no_credit' } })
  const router = await openDetails()
  type('Année', '2019')

  fireEvent.click(generate())

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/offres')
  })
  expect(stored()?.draftId).toBe(DRAFT_ID)
  expect(stored()?.details.year).toBe('2019')
  expect(reportError).not.toHaveBeenCalled()
})

test('with an unreadable balance, no notice and "Générer" stays enabled', async () => {
  storeDraft()
  server.answerCredits({ status: 500, body: {} })
  await openDetails()

  expect(screen.queryByText(NO_CREDIT)).not.toBeInTheDocument()
  expect(generate()).toBeEnabled()
  fireEvent.click(generate())
  await findTitle('Résultat')
})

test('without an uploaded photo, step 2 is replaced with step 1', async () => {
  storeDraft({ photos: [] })
  const router = open(DETAILS)

  await findTitle('Nouveau véhicule')
  expect(router.state.location.search).toBe('')
  expect(router.state.historyAction).toBe('REPLACE')
})

// The pre-fill of "Marque & Modèle".

/** The pre-fill has answered, or given up: the draft says so. */
async function prefillDone() {
  await waitFor(() => {
    expect(stored()?.prefill?.status).toBe('done')
  })
}

function expectNoSuggestion() {
  expect(field('Marque & Modèle')).not.toHaveAccessibleDescription(SUGGESTED)
  expect(screen.queryByText(SUGGESTED)).not.toBeInTheDocument()
}

/** Goes to step 1 by the link, then back to step 2. */
async function backAndForth() {
  fireEvent.click(screen.getByRole('link', { name: 'Photos' }))
  await findTitle('Nouveau véhicule')
  const next = screen.getByRole('button', { name: 'Continuer' })
  await waitFor(() => {
    expect(next).toBeEnabled()
  })
  fireEvent.click(next)
  await findTitle('Détails')
}

test('the first photo is analysed, and its suggestion fills the empty field with a marker', async () => {
  storeDraft({ photos: [PHOTO, SECOND_PHOTO] })
  const release = server.holdNextPrefill(suggestion('Peugeot 308'))
  await openDetails()

  const status = await screen.findByText(ANALYSING)
  expect(status.closest('[role="status"]')).not.toBeNull()
  for (const [label] of FIELDS) {
    expect(field(label)).toBeEnabled()
    expect(field(label)).not.toHaveAttribute('readonly')
  }
  expect(prefillRequests).toEqual([
    { owner: USER_ID, body: { draft_id: DRAFT_ID, path: PHOTO.path } },
  ])
  expect(stored()?.prefill).toEqual({ status: 'requested', touched: false })

  release()

  await waitFor(() => {
    expect(field('Marque & Modèle')).toHaveValue('Peugeot 308')
  })
  expect(field('Marque & Modèle')).toHaveAccessibleDescription(SUGGESTED)
  expect(screen.getByText(SUGGESTED)).toBeVisible()
  expect(screen.queryByText(ANALYSING)).not.toBeInTheDocument()
  expect(stored()).toMatchObject({
    details: { makeModel: 'Peugeot 308' },
    prefill: { status: 'done', suggested: 'Peugeot 308', touched: false },
  })
  expect(reportError).not.toHaveBeenCalled()
})

test('a value typed during the analysis is never overwritten', async () => {
  storeDraft()
  const release = server.holdNextPrefill(suggestion('Peugeot 308'))
  await openDetails()
  await screen.findByText(ANALYSING)

  type('Marque & Modèle', 'Renault Clio')
  release()
  await prefillDone()

  expect(field('Marque & Modèle')).toHaveValue('Renault Clio')
  expectNoSuggestion()
  expect(stored()?.details.makeModel).toBe('Renault Clio')
})

test('a field typed then erased during the analysis stays empty', async () => {
  storeDraft()
  const release = server.holdNextPrefill(suggestion('Peugeot 308'))
  await openDetails()
  await screen.findByText(ANALYSING)

  type('Marque & Modèle', 'R')
  type('Marque & Modèle', '')
  release()
  await prefillDone()

  expect(field('Marque & Modèle')).toHaveValue('')
  expectNoSuggestion()
})

test('a value typed before the analysis is never overwritten', async () => {
  storeDraft({ details: { ...EMPTY_DETAILS, makeModel: 'Renault Clio' } })
  server.answerPrefill(suggestion('Peugeot 308'))
  await openDetails()

  await prefillDone()

  expect(field('Marque & Modèle')).toHaveValue('Renault Clio')
  expectNoSuggestion()
})

test('editing a suggested field removes the marker', async () => {
  storeDraft()
  server.answerPrefill(suggestion('Peugeot 308'))
  await openDetails()
  await waitFor(() => {
    expect(field('Marque & Modèle')).toHaveAccessibleDescription(SUGGESTED)
  })

  type('Marque & Modèle', 'Peugeot 3008')
  expectNoSuggestion()
  type('Marque & Modèle', 'Peugeot 308')
  expectNoSuggestion()
  expect(stored()?.prefill).toMatchObject({ touched: true })
})

test('without an answer after 5 s, the analysis stops silently and the form stays usable', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // `AbortSignal.timeout` follows the real clock: here, the fake one.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(() => {
      controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
    }, ms)
    return controller.signal
  })
  storeDraft()
  server.answerPrefill('silent')
  await openDetails()
  await screen.findByText(ANALYSING)

  await vi.advanceTimersByTimeAsync(4_500)
  expect(screen.getByText(ANALYSING)).toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(600)

  await waitFor(() => {
    expect(screen.queryByText(ANALYSING)).not.toBeInTheDocument()
  })
  await prefillDone()
  expect(field('Marque & Modèle')).toHaveValue('')
  expectNoSuggestion()
  fillAll()
  expectAllFilled()
  fireEvent.click(generate())
  await findTitle('Résultat')
  expect(reportError).not.toHaveBeenCalled()
})

test.each([
  ['a server error', { status: 500, body: {} }],
  ['a refusal', { status: 403, body: { error: 'no_credit' } }],
  ['no suggestion', { status: 200, body: { suggestion: null, reason: 'failed' } }],
  ['a broken suggestion', { status: 200, body: { suggestion: { make_model: 42 } } }],
  ['a network failure', 'offline' as const],
])('after %s, the status goes and the form is unchanged, without a message', async (_, answer) => {
  storeDraft()
  server.answerPrefill(answer)
  await openDetails()

  await prefillDone()

  await waitFor(() => {
    expect(screen.queryByText(ANALYSING)).not.toBeInTheDocument()
  })
  expect(field('Marque & Modèle')).toHaveValue('')
  expectNoSuggestion()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(stored()?.details).toEqual(EMPTY_DETAILS)
  expect(reportError).not.toHaveBeenCalled()
})

test('going back and forth during the analysis sends no second request', async () => {
  storeDraft()
  const release = server.holdNextPrefill(suggestion('Peugeot 308'))
  await openDetails()
  await screen.findByText(ANALYSING)

  await backAndForth()
  release()

  await waitFor(() => {
    expect(field('Marque & Modèle')).toHaveValue('Peugeot 308')
  })
  expect(field('Marque & Modèle')).toHaveAccessibleDescription(SUGGESTED)
  await backAndForth()
  expect(field('Marque & Modèle')).toHaveAccessibleDescription(SUGGESTED)
  expect(prefillRequests).toHaveLength(1)
})

test('a draft whose analysis was already requested is not analysed again', async () => {
  storeDraft({ prefill: { status: 'requested', touched: false } })
  await openDetails()

  expect(prefillRequests).toHaveLength(0)
  expect(screen.queryByText(ANALYSING)).not.toBeInTheDocument()
})

test('without credit, the photo is not analysed', async () => {
  storeDraft()
  server.answerCredits(credits())
  await openDetails()

  expect(await screen.findByText(NO_CREDIT)).toBeVisible()
  expect(prefillRequests).toHaveLength(0)
  expect(screen.queryByText(ANALYSING)).not.toBeInTheDocument()
  expect(stored()?.prefill).toBeUndefined()
})

test('with an unreadable balance, the photo is analysed', async () => {
  storeDraft()
  server.answerCredits({ status: 500, body: {} })
  server.answerPrefill(suggestion('Peugeot 308'))
  await openDetails()

  await waitFor(() => {
    expect(field('Marque & Modèle')).toHaveValue('Peugeot 308')
  })
  expect(prefillRequests).toHaveLength(1)
})

// The start of the generation.

const START_ERRORS = [
  [402, 'no_credit', 'Vous n’avez plus de crédit.'],
  [422, 'photo_limit', 'L’essai gratuit est limité à 4 photos.'],
  [403, 'unverified', 'Confirmez votre adresse email pour générer un pack.'],
  [
    503,
    'generation_unavailable',
    'La génération est momentanément indisponible. Réessayez plus tard.',
  ],
  [429, 'rate_limited', 'Trop d’échecs aujourd’hui. Réessayez demain.'],
  [409, 'photos_mismatch', 'Vos photos ont changé. Revenez à l’étape 1.'],
  [403, 'foreign_path', 'Vos photos ont changé. Revenez à l’étape 1.'],
] as const
const NETWORK = 'Connexion impossible. Vérifiez votre réseau puis réessayez.'

test('"Générer" sends the draft, clears it and replaces step 2 with the result', async () => {
  storeDraft({ photos: [PHOTO, SECOND_PHOTO], decor: 'bright_studio', maskPlate: false })
  const router = await openDetails()
  fillAll()

  fireEvent.click(generate())

  await findTitle('Résultat')
  expect(packRequests).toEqual([
    {
      owner: USER_ID,
      body: {
        idempotencyKey: DRAFT_ID,
        draftId: DRAFT_ID,
        photos: [PHOTO.path, SECOND_PHOTO.path],
        specs: {
          year: 2019,
          mileage: 68_000,
          fuel_gearbox: 'Manuelle · Diesel',
          price: 17_990,
          notes: 'Première main, carnet d’entretien à jour',
        },
        makeModel: 'Peugeot 308',
        decor: 'bright_studio',
        maskPlate: false,
      },
    },
  ])
  expect(router.state.location.pathname).toBe(`/vehicules/${VEHICLE_ID}`)
  expect(router.state.historyAction).toBe('REPLACE')
  expect(stored()).toBeNull()
})

test('"Générer" is disabled while the start is pending', async () => {
  storeDraft()
  server.answerPack('pending')
  await openDetails()

  fireEvent.click(generate())

  await waitFor(() => {
    expect(generate()).toBeDisabled()
  })
  fireEvent.click(generate())
  expect(packRequests).toHaveLength(1)
})

test.each(START_ERRORS)(
  'a refusal %i %s is explained, and the draft is kept',
  async (status, code, message) => {
    storeDraft()
    server.answerPack({ status, body: { error: code } })
    const router = await openDetails()
    type('Année', '2019')

    fireEvent.click(generate())

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(router.state.location.search).toBe('?etape=details')
    expect(stored()?.details.year).toBe('2019')
    expect(generate()).toBeEnabled()
    expect(reportError).not.toHaveBeenCalled()
  },
)

test('a network failure is explained, and a retry reuses the same key', async () => {
  storeDraft()
  server.answerNextPacks('offline')
  await openDetails()

  fireEvent.click(generate())

  expect(await screen.findByRole('alert')).toHaveTextContent(NETWORK)
  expect(stored()?.draftId).toBe(DRAFT_ID)

  fireEvent.click(generate())

  await findTitle('Résultat')
  expect(packRequests.map(({ body }) => body.idempotencyKey)).toEqual([DRAFT_ID, DRAFT_ID])
  expect(stored()).toBeNull()
})

test('an unexpected answer is reported with its status only, and the draft is kept', async () => {
  storeDraft()
  server.answerPack({ status: 500, body: { error: 'unexpected' } })
  await openDetails()

  fireEvent.click(generate())

  expect(await screen.findByRole('alert')).toHaveTextContent('Une erreur est survenue. Réessayez.')
  expect(reportError).toHaveBeenCalledWith(new Error('Unexpected answer: pack 500 unexpected'))
  expect(stored()?.draftId).toBe(DRAFT_ID)
})
