import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  deleteVehicleRequests,
  openSession,
  startAuthServer,
  vehicle,
  VEHICLE_ID,
  vehicleList,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const AD_COPY = {
  title: 'Peugeot 308',
  hook: 'Une compacte sobre.',
  bullets: ['Première main'],
  call_to_action: 'Appelez-nous.',
}
const COMPLETED = vehicle({
  title: 'Peugeot 308',
  status: 'completed',
  original_photos: ['fictitious-user/draft/photo-1'],
  generated_photos: [`fictitious-user/${VEHICLE_ID}/0.jpg`],
  ad_copy: AD_COPY,
  photos_expire_at: '2099-02-13T23:30:00+00:00',
})

const REMOVE = 'Supprimer le véhicule'
const TITLE = 'Supprimer ce véhicule ?'
const TEXT =
  'Les photos, l’annonce et les détails de ce véhicule seront supprimés définitivement. Vos crédits ne changent pas.'
const DELETED = 'Véhicule supprimé.'
const PROCESSING = 'Ce véhicule est encore en préparation. Réessayez une fois le pack terminé.'
const NETWORK = 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'
const UNEXPECTED = 'Une erreur est survenue. Réessayez.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  openSession()
  server.setProfile({ garageName: 'Garage Test', phone: '+33639981234' })
  server.answerVehicle(COMPLETED)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(reportError).mockClear()
})

const removeButton = () => screen.findByRole('button', { name: REMOVE })
const dialog = () => screen.getByRole('alertdialog', { name: TITLE })

async function openDialog() {
  const router = open(`/vehicules/${VEHICLE_ID}`)
  await findTitle('Résultat')
  const button = await removeButton()
  fireEvent.click(button)
  return { router, button }
}

const confirm = () => {
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Supprimer' }))
}

test('the button opens an alert dialog with its title, its text and two buttons', async () => {
  await openDialog()

  const shown = dialog()
  expect(shown).toHaveAccessibleDescription(TEXT)
  expect(within(shown).getByRole('button', { name: 'Annuler' })).toBeEnabled()
  expect(within(shown).getByRole('button', { name: 'Supprimer' })).toBeEnabled()
  expect(deleteVehicleRequests).toEqual([])
})

test('"Annuler" closes the dialog, deletes nothing, and gives the focus back to the button', async () => {
  const { button } = await openDialog()

  fireEvent.click(within(dialog()).getByRole('button', { name: 'Annuler' }))

  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
  expect(button).toHaveFocus()
  expect(deleteVehicleRequests).toEqual([])
})

test('Escape closes the dialog, deletes nothing, and gives the focus back to the button', async () => {
  const { button } = await openDialog()

  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
  expect(button).toHaveFocus()
  expect(deleteVehicleRequests).toEqual([])
})

test('while deleting, the confirm button is disabled and the dialog cannot close', async () => {
  server.answerDeleteVehicle('pending')
  await openDialog()

  confirm()

  const deleting = await within(dialog()).findByRole('button', { name: 'Suppression…' })
  expect(deleting).toBeDisabled()
  expect(within(dialog()).getByRole('button', { name: 'Annuler' })).toBeDisabled()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(dialog()).toBeInTheDocument()
  expect(deleteVehicleRequests).toEqual([{ vehicleId: VEHICLE_ID }])
})

test('once deleted, the list opens with "Véhicule supprimé." in a status', async () => {
  server.answerVehicle(vehicleList())
  server.answerNextVehicles(COMPLETED)
  const { router } = await openDialog()

  confirm()

  await findTitle('Mes véhicules')
  expect(router.state.location.pathname).toBe('/vehicules')
  const status = screen.getAllByRole('status').find((node) => node.textContent === DELETED)
  expect(status).toBeDefined()
  expect(deleteVehicleRequests).toEqual([{ vehicleId: VEHICLE_ID }])
})

test('a vehicle already deleted, 404, also opens the list', async () => {
  server.answerDeleteVehicle({ status: 404, body: { error: 'not_found' } })
  server.answerVehicle(vehicleList())
  server.answerNextVehicles(COMPLETED)
  await openDialog()

  confirm()

  await findTitle('Mes véhicules')
  expect(screen.getByText(DELETED)).toBeVisible()
})

test.each([
  ['a processing vehicle', { status: 409, body: { error: 'processing' } } as const, PROCESSING],
  ['no network', 'offline' as const, NETWORK],
  ['a server error', { status: 500, body: { error: 'unexpected' } } as const, UNEXPECTED],
])('%s: the dialog closes, the page stays and says why', async (_, answer, message) => {
  server.answerDeleteVehicle(answer)
  const { router } = await openDialog()

  confirm()

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  expect(router.state.location.pathname).toBe(`/vehicules/${VEHICLE_ID}`)
  expect(screen.getByRole('button', { name: REMOVE })).toBeEnabled()
})

test('only an unexpected answer is reported, with its status only', async () => {
  server.answerDeleteVehicle({ status: 500, body: { error: 'unexpected' } })
  await openDialog()

  confirm()

  await screen.findByRole('alert')
  expect(vi.mocked(reportError).mock.calls).toEqual([
    [new Error('Unexpected answer: delete vehicle 500')],
  ])
})

test('a failed vehicle can be deleted', async () => {
  server.answerVehicle(vehicle({ title: 'Peugeot 308', status: 'failed' }))
  open(`/vehicules/${VEHICLE_ID}`)
  expect(await removeButton()).toBeEnabled()
})

test('an expired vehicle can be deleted', async () => {
  server.answerVehicle(
    vehicle({
      title: 'Peugeot 308',
      status: 'completed',
      original_photos: ['fictitious-user/draft/photo-1'],
      generated_photos: [`fictitious-user/${VEHICLE_ID}/0.jpg`],
      ad_copy: AD_COPY,
      photos_expire_at: '2026-01-01T00:00:00+00:00',
    }),
  )
  open(`/vehicules/${VEHICLE_ID}`)
  expect(await removeButton()).toBeEnabled()
})

test('a processing vehicle has no button', async () => {
  server.answerVehicle(vehicle({ title: 'Peugeot 308', status: 'processing' }))
  open(`/vehicules/${VEHICLE_ID}`)

  expect(await screen.findByText('Génération en cours...')).toBeVisible()
  expect(screen.queryByRole('button', { name: REMOVE })).not.toBeInTheDocument()
})
