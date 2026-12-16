import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  creditRequests,
  listRow,
  openSession,
  outputFetches,
  outputSignRequests,
  serverCalls,
  startAuthServer,
  vehicle,
  VEHICLE_ID,
  vehicleList,
  vehicleReads,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const OUTPUTS = [`fictitious-user/${VEHICLE_ID}/0.jpg`]
const AD_COPY = {
  title: 'Peugeot 308',
  hook: 'Une compacte sobre.',
  bullets: ['Première main'],
  call_to_action: 'Appelez-nous.',
}
const COMPLETED = vehicle({
  title: 'Peugeot 308',
  status: 'completed',
  generated_photos: OUTPUTS,
  ad_copy: AD_COPY,
  // Far ahead: the real clock decides whether the photos expired.
  photos_expire_at: '2099-02-14T10:00:00+00:00',
})

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(reportError).mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
})

const vehicleSection = () => screen.getByRole('region', { name: 'Vos véhicules' })

/** Opens the list with one vehicle of this status, then answers the reads of the result screen. */
async function openList(
  status: 'processing' | 'completed' | 'failed',
  shown = vehicle({ status }),
) {
  server.answerNextVehicles(
    vehicleList(listRow(1, { id: VEHICLE_ID, title: 'Peugeot 308', status })),
  )
  server.answerVehicle(shown)
  const router = open('/vehicules')
  await findTitle('Mes véhicules')
  const row = await within(vehicleSection()).findByRole('link', { name: /Peugeot 308/ })
  return { router, row }
}

test('each row is one link to its vehicle, named by its title, day and status', async () => {
  server.answerVehicle(
    vehicleList(
      listRow(1, { status: 'processing' }),
      listRow(2, { status: 'failed' }),
      listRow(3, { status: 'completed' }),
    ),
  )
  open('/vehicules')
  await findTitle('Mes véhicules')

  const items = await within(vehicleSection()).findAllByRole('listitem')
  expect(items).toHaveLength(3)
  for (const [index, label] of ['En cours', 'Échoué', 'Terminé'].entries()) {
    const links = within(items[index] as HTMLElement).getAllByRole('link')
    expect(links).toHaveLength(1)
    const id = listRow(index + 1).id
    expect(links[0]).toHaveAttribute('href', `/vehicules/${id}`)
    expect(links[0]).toHaveAccessibleName(
      expect.stringMatching(
        new RegExp(`Véhicule ${String(index + 1)}.*16 décembre 2026.*${label}`),
      ),
    )
  }
})

test('a processing row opens the result screen, which keeps reading', async () => {
  const { router, row } = await openList('processing')

  fireEvent.click(row)

  await findTitle('Résultat')
  expect(router.state.location.pathname).toBe(`/vehicules/${VEHICLE_ID}`)
  expect(await screen.findByText('Génération en cours...')).toBeVisible()
  expect(vehicleReads.at(-1)?.get('id')).toBe(`eq.${VEHICLE_ID}`)
})

test('a completed row opens its photos and listing', async () => {
  const { row } = await openList('completed', COMPLETED)

  fireEvent.click(row)

  expect(await screen.findByRole('img', { name: 'Après : photo 1' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Titre' })).toHaveTextContent('Peugeot 308')
  expect(screen.getByRole('button', { name: "Copier l'annonce" })).toBeEnabled()
})

test('a failed row opens the failure with "Réessayer", and signs no output', async () => {
  const { row } = await openList('failed')

  fireEvent.click(row)

  expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Tout télécharger' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: "Copier l'annonce" })).not.toBeInTheDocument()
  expect(outputSignRequests).toEqual([])
})

test('a processing vehicle signs no output and offers no download or copy', async () => {
  const { row } = await openList('processing')

  fireEvent.click(row)

  await screen.findByText('Génération en cours...')
  expect(screen.queryByRole('button', { name: 'Tout télécharger' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: "Copier l'annonce" })).not.toBeInTheDocument()
  expect(outputSignRequests).toEqual([])
})

test('reopening, downloading and copying call no function and no rpc', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  URL.createObjectURL = vi.fn(() => 'blob:https://app.example.test/zip')
  URL.revokeObjectURL = vi.fn()
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const { row } = await openList('completed', COMPLETED)

  fireEvent.click(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Télécharger la photo 1' }))
  await waitFor(() => {
    expect(outputSignRequests.length).toBeGreaterThan(0)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Tout télécharger' }))
  await waitFor(() => {
    expect(outputFetches).toContain(OUTPUTS[0])
  })
  fireEvent.click(screen.getByRole('button', { name: "Copier l'annonce" }))
  expect(await screen.findByText('Annonce copiée')).toBeVisible()

  expect(writeText).toHaveBeenCalled()
  expect(serverCalls).toEqual([])
})

test('the back link returns to page 1 of the list and reads the balance again', async () => {
  const { row } = await openList('failed')
  fireEvent.click(row)
  await screen.findByRole('button', { name: 'Réessayer' })
  const balanceReads = creditRequests.length
  server.answerNextVehicles(vehicleList(listRow(1, { id: VEHICLE_ID, title: 'Peugeot 308' })))

  fireEvent.click(screen.getByRole('link', { name: 'Mes véhicules' }))

  await findTitle('Mes véhicules')
  await waitFor(() => {
    expect(creditRequests.length).toBeGreaterThan(balanceReads)
  })
  const listRead = vehicleReads.at(-1)
  expect(listRead?.get('id')).toBeNull()
  expect([...(listRead?.keys() ?? [])].some((key) => key === 'or' || key === 'and')).toBe(false)
})
