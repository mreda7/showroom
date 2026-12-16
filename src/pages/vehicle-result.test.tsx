import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  openSession,
  outputSignRequests,
  packRequests,
  rawSignRequests,
  startAuthServer,
  vehicle,
  VEHICLE_ID,
  vehicleReads,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const ADDRESS = `/vehicules/${VEHICLE_ID}`
const NEW_ID = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d'
const ORIGINALS = ['fictitious-user/draft/photo-1', 'fictitious-user/draft/photo-2']
const OUTPUTS = [`fictitious-user/${VEHICLE_ID}/0.jpg`, `fictitious-user/${VEHICLE_ID}/1.jpg`]
const AD_COPY = {
  title: 'Peugeot 308 <b>1.5 BlueHDi</b>',
  hook: 'Une compacte sobre et bien entretenue.',
  bullets: ['Première main', 'Carnet d’entretien à jour'],
  call_to_action: 'Contactez-nous pour l’essayer.',
}
const COMPLETED = vehicle({
  title: 'Peugeot 308',
  status: 'completed',
  original_photos: ORIGINALS,
  generated_photos: OUTPUTS,
  ad_copy: AD_COPY,
  // Already 14 February in Paris. Far ahead: the real clock decides whether the photos expired.
  photos_expire_at: '2099-02-13T23:30:00+00:00',
})
const FAILED = vehicle({ title: 'Peugeot 308', status: 'failed' })

const LOADING = 'Génération en cours...'
const OTHER = 'Traiter un autre véhicule'
const AVAILABLE = 'Photos disponibles jusqu’au 14 février 2099'
const PHONE_HINT = 'Ajoutez votre numéro de téléphone à votre profil pour l’inclure dans l’annonce.'
const FAILURE = 'La génération a échoué. Votre crédit vous a été rendu.'
const PHOTOS_GONE = 'Les photos ne sont plus disponibles. Recommencez avec de nouvelles photos.'
const LOST =
  'Connexion perdue. La génération continue : le résultat s’affichera dès le retour du réseau.'
const NOT_FOUND = 'Véhicule introuvable.'
const UNREADABLE = 'Impossible d’afficher l’état de la génération pour le moment.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
  server.setProfile({ garageName: 'Garage Test', phone: '+33639981234' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.mocked(reportError).mockClear()
})

const retry = () => screen.getByRole('button', { name: 'Réessayer' })
/** The failure is announced in one status, its two sentences apart. */
const failed = async () => {
  await waitFor(() => {
    expect(screen.getByRole('status')).toHaveTextContent(FAILURE)
  })
}
const heading = () => screen.getByRole('heading', { level: 1, name: 'Résultat' })

async function openResult(address = ADDRESS) {
  const router = open(address)
  await findTitle('Résultat')
  return router
}

test('while processing, the screen shows the progress, a status and a way out', async () => {
  await openResult()

  expect(await screen.findByRole('status')).toHaveTextContent(LOADING)
  expect(screen.getByText('Véhicule')).toBeVisible()
  expect(screen.getByText('Étape 3 sur 3')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: OTHER })).toHaveAttribute('href', '/vehicules/nouveau')
  expect(vehicleReads[0]?.get('id')).toBe(`eq.${VEHICLE_ID}`)
})

test('the subtitle is the title of the vehicle', async () => {
  server.answerVehicle(vehicle({ title: 'Peugeot 308' }))
  await openResult()

  expect(await screen.findByText('Peugeot 308')).toBeVisible()
})

test('"Traiter un autre véhicule" calls no function and leaves the job running', async () => {
  await openResult()
  await screen.findByRole('status')

  fireEvent.click(screen.getByRole('link', { name: OTHER }))

  await findTitle('Nouveau véhicule')
  expect(packRequests).toHaveLength(0)
})

test('the screen reads the vehicle every 2 s until it is completed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerNextVehicles(vehicle(), vehicle())
  server.answerVehicle(COMPLETED)
  await openResult()
  await screen.findByText(LOADING)

  await vi.advanceTimersByTimeAsync(2_000)
  expect(vehicleReads).toHaveLength(2)
  expect(screen.getByText(LOADING)).toBeVisible()
  await vi.advanceTimersByTimeAsync(2_000)

  expect(await screen.findByText(AVAILABLE)).toBeVisible()
  expect(vehicleReads).toHaveLength(3)
  await waitFor(() => {
    expect(heading()).toHaveFocus()
  })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(vehicleReads).toHaveLength(3)
})

test('the reads stop when the screen is left', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await openResult()
  await screen.findByText(LOADING)

  fireEvent.click(screen.getByRole('link', { name: OTHER }))
  await findTitle('Nouveau véhicule')
  const reads = vehicleReads.length
  await vi.advanceTimersByTimeAsync(10_000)

  expect(vehicleReads).toHaveLength(reads)
})

test('a completed pack shows each photo before and after, and the listing', async () => {
  server.answerVehicle(COMPLETED)
  await openResult()

  expect(await screen.findByText(AVAILABLE)).toBeVisible()
  for (const number of [1, 2]) {
    const before = await screen.findByRole('img', { name: `Avant : photo ${number}` })
    const after = await screen.findByRole('img', { name: `Après : photo ${number}` })
    expect(before.getAttribute('src')).toContain('raw-token')
    expect(after.getAttribute('src')).toContain('output-token')
  }
  expect(rawSignRequests).toEqual(ORIGINALS.map((path) => ({ path, expiresIn: 60 })))
  expect(outputSignRequests).toEqual(OUTPUTS.map((path) => ({ path, expiresIn: 60 })))

  // The parts of the listing are named as on the welcome screen and in the acceptance test.
  const section = (name: string) => screen.getByRole('region', { name })
  expect(section('Titre')).toHaveTextContent(AD_COPY.title)
  expect(section('Présentation')).toHaveTextContent(AD_COPY.hook)
  const bullets = within(section('Points clés') as HTMLElement).getAllByRole('listitem')
  expect(bullets.map((item) => item.textContent)).toEqual(AD_COPY.bullets)
  expect(section('Contact')).toHaveTextContent(AD_COPY.call_to_action)
  // Text only: the markup of the listing is not interpreted.
  expect(document.querySelector('main b')).toBeNull()
  expect(screen.queryByText(PHONE_HINT)).not.toBeInTheDocument()
})

test('a completed pack offers to download each photo, all of them, and to copy the listing', async () => {
  server.answerVehicle(COMPLETED)
  await openResult()

  await screen.findByText(AVAILABLE)
  expect(screen.getByRole('button', { name: 'Télécharger la photo 1' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Télécharger la photo 2' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Tout télécharger' })).toBeEnabled()
  expect(screen.getByRole('button', { name: "Copier l'annonce" })).toBeEnabled()
})

test('an expired pack shows "Photos expirées" and a placeholder, signs nothing, and still copies the listing', async () => {
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  server.answerVehicle(
    vehicle({
      title: 'Peugeot 308',
      status: 'completed',
      original_photos: ORIGINALS,
      generated_photos: OUTPUTS,
      ad_copy: AD_COPY,
      photos_expire_at: '2026-01-01T00:00:00+00:00',
    }),
  )
  await openResult()

  const expired = await screen.findByText('Photos expirées')
  expect(expired).toBeVisible()
  expect(screen.getByRole('region', { name: 'Titre' })).toHaveTextContent(AD_COPY.title)
  const placeholder = document.querySelector('main svg[aria-hidden="true"].lucide-car')
  expect(placeholder).not.toBeNull()
  expect(screen.queryByRole('img', { name: /^(Avant|Après)/ })).not.toBeInTheDocument()
  expect(screen.queryByText(/^Photos disponibles jusqu/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Télécharger la photo/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Tout télécharger' })).not.toBeInTheDocument()
  expect(rawSignRequests).toEqual([])
  expect(outputSignRequests).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: "Copier l'annonce" }))

  expect(await screen.findByText('Annonce copiée')).toBeVisible()
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining(AD_COPY.hook))
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
})

test('a completed pack without a phone in the profile suggests adding it', async () => {
  server.answerVehicle(COMPLETED)
  server.setProfile({ garageName: 'Garage Test', phone: null })
  await openResult()

  expect(await screen.findByText(PHONE_HINT)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Compléter mon profil' })).toHaveAttribute(
    'href',
    '/vehicules',
  )
})

test('an unreadable profile shows no hint', async () => {
  server.answerVehicle(COMPLETED)
  server.setGarage({ answer: { status: 500, body: {} } })
  await openResult()

  await screen.findByText(AVAILABLE)
  await waitFor(() => {
    expect(screen.queryByText(PHONE_HINT)).not.toBeInTheDocument()
  })
})

test('a profile with no row shows no hint', async () => {
  server.answerVehicle(COMPLETED)
  server.setGarage({ answer: { status: 200, body: [] } })
  await openResult()

  await screen.findByText(AVAILABLE)
  expect(screen.queryByText(PHONE_HINT)).not.toBeInTheDocument()
})

test('a failed pack says that the credit is back, with "Réessayer" and a way out', async () => {
  server.answerVehicle(FAILED)
  await openResult()

  await failed()
  expect(screen.getByText('Votre crédit vous a été rendu.', { exact: true })).toBeVisible()
  expect(retry()).toBeEnabled()
  expect(screen.getByRole('link', { name: OTHER })).toHaveAttribute('href', '/vehicules/nouveau')
  expect(screen.queryByText(LOADING)).not.toBeInTheDocument()
})

test('"Réessayer" starts a new pack from the failed one and shows it', async () => {
  server.answerNextVehicles(FAILED)
  server.answerPack({ status: 200, body: { vehicleId: NEW_ID, status: 'processing' } })
  const router = await openResult()
  await failed()

  fireEvent.click(retry())

  await waitFor(() => {
    expect(router.state.location.pathname).toBe(`/vehicules/${NEW_ID}`)
  })
  expect(await screen.findByText(LOADING)).toBeVisible()
  const [request] = packRequests
  expect(request?.owner).toBe('fictitious-user')
  expect(request?.body.retryOf).toBe(VEHICLE_ID)
  expect(request?.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
  expect(request?.body.idempotencyKey).not.toBe(VEHICLE_ID)
  expect(Object.keys(request?.body ?? {})).toHaveLength(2)
  await waitFor(() => {
    expect(vehicleReads.at(-1)?.get('id')).toBe(`eq.${NEW_ID}`)
  })
})

test('"Réessayer" with photos that are gone says to start again', async () => {
  server.answerVehicle(FAILED)
  server.answerPack({ status: 410, body: { error: 'photos_gone' } })
  await openResult()
  await failed()

  fireEvent.click(retry())

  expect(await screen.findByRole('alert')).toHaveTextContent(PHOTOS_GONE)
  expect(screen.getByRole('link', { name: 'Préparer un véhicule' })).toHaveAttribute(
    'href',
    '/vehicules/nouveau',
  )
})

test('"Réessayer" without credit says so', async () => {
  server.answerVehicle(FAILED)
  server.answerPack({ status: 402, body: { error: 'no_credit' } })
  await openResult()
  await failed()

  fireEvent.click(retry())

  expect(await screen.findByRole('alert')).toHaveTextContent('Vous n’avez plus de crédit.')
  expect(retry()).toBeEnabled()
})

test('a read without network says that the generation goes on, until a read succeeds', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.answerNextVehicles('offline', 'offline')
  server.answerVehicle(COMPLETED)
  await openResult()

  expect(await screen.findByRole('alert')).toHaveTextContent(LOST)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(vehicleReads).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(vehicleReads).toHaveLength(2)
  expect(screen.getByRole('alert')).toHaveTextContent(LOST)
  await vi.advanceTimersByTimeAsync(5_000)

  expect(await screen.findByText(AVAILABLE)).toBeVisible()
  expect(screen.queryByText(LOST)).not.toBeInTheDocument()
  expect(reportError).not.toHaveBeenCalled()
})

test('reads refused three times in a row stop with a message, and "Réessayer" reads again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const refused = { status: 500, body: { message: 'fictitious failure' } }
  server.answerNextVehicles(refused, refused, refused)
  server.answerVehicle(COMPLETED)
  await openResult()

  await vi.advanceTimersByTimeAsync(4_000)
  expect(await screen.findByRole('alert')).toHaveTextContent(UNREADABLE)
  expect(vehicleReads).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(vehicleReads).toHaveLength(3)

  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Réessayer' }))

  expect(await screen.findByText(AVAILABLE)).toBeVisible()
  expect(vehicleReads).toHaveLength(4)
  expect(screen.queryByText(UNREADABLE)).not.toBeInTheDocument()
})

test('a browser offline shows the alert, and the next read removes it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await openResult()
  await screen.findByText(LOADING)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

  window.dispatchEvent(new Event('offline'))

  expect(await screen.findByRole('alert')).toHaveTextContent(LOST)
  online.mockReturnValue(true)
  window.dispatchEvent(new Event('online'))
  const reads = vehicleReads.length
  await vi.advanceTimersByTimeAsync(5_000)
  expect(vehicleReads.length).toBeGreaterThan(reads)
  await waitFor(() => {
    expect(screen.queryByText(LOST)).not.toBeInTheDocument()
  })
})

test('an address that is not a vehicle is not found, without a read', async () => {
  await openResult('/vehicules/not-a-vehicle')

  expect(await screen.findByText(NOT_FOUND)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Préparer un véhicule' })).toHaveAttribute(
    'href',
    '/vehicules/nouveau',
  )
  expect(vehicleReads).toHaveLength(0)
  expect(reportError).not.toHaveBeenCalled()
})

test('a vehicle that row level security hides is not found, as a wrong address', async () => {
  server.answerVehicle({ status: 200, body: [] })
  await openResult()

  expect(await screen.findByText(NOT_FOUND)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Préparer un véhicule' })).toBeVisible()
  expect(screen.queryByText(LOADING)).not.toBeInTheDocument()
  expect(reportError).not.toHaveBeenCalled()
})

test('a link "Mes véhicules" comes first, above the title, and leads to the list', async () => {
  await openResult()
  await screen.findByText(LOADING)

  const back = screen.getByRole('link', { name: 'Mes véhicules' })
  expect(back).toHaveAttribute('href', '/vehicules')
  const main = screen.getByRole('main')
  expect(within(main).getAllByRole('link')[0]).toBe(back)
  expect(back.compareDocumentPosition(heading()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const arrow of back.querySelectorAll('svg')) {
    expect(arrow).toHaveAttribute('aria-hidden', 'true')
  }
})

test('a malformed id, an unknown id and the id of another garage show the same screen', async () => {
  const shown: string[] = []
  for (const [address, answer] of [
    ['/vehicules/not-a-vehicle', undefined],
    [`/vehicules/${NEW_ID}`, { status: 200, body: [] }],
    // Row level security hides the vehicle of another garage: no row, as for an unknown id.
    [ADDRESS, { status: 200, body: [] }],
  ] as const) {
    if (answer) server.answerVehicle(answer)
    await openResult(address)
    await screen.findByText(NOT_FOUND)
    shown.push(screen.getByRole('main').innerHTML)
    cleanup()
  }

  expect(new Set(shown).size).toBe(1)
  expect(reportError).not.toHaveBeenCalled()
})
