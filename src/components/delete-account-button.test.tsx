import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import {
  deleteAccountRequests,
  openSession,
  SESSION_KEY,
  signOuts,
  startAuthServer,
  vehicleList,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const REMOVE = 'Supprimer mon compte'
const TITLE = 'Supprimer votre compte ?'
const TEXT =
  "Votre profil, votre logo, vos véhicules et toutes leurs photos seront supprimés définitivement. Vos crédits restants seront perdus. Les écritures de crédits sont conservées sans lien avec vous, comme la loi l'exige."
const CONFIRM = 'Supprimer définitivement'
const DELETED = 'Votre compte a été supprimé.'
const REAUTHENTICATE = 'Pour supprimer votre compte, reconnectez-vous.'
const PROCESSING = 'Un véhicule est encore en préparation. Réessayez une fois le pack terminé.'
const NETWORK = 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'
const UNEXPECTED = 'Une erreur est survenue. Réessayez.'
const WELCOME = 'Du parking au showroom en 2 minutes.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  server.answerVehicle(vehicleList())
  openSession()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(reportError).mockClear()
})

const dialog = () => screen.getByRole('alertdialog', { name: TITLE })

async function openDialog() {
  const router = open('/vehicules')
  await findTitle('Mes véhicules')
  const button = await screen.findByRole('button', { name: REMOVE })
  fireEvent.click(button)
  return { router, button }
}

const confirm = () => {
  fireEvent.click(within(dialog()).getByRole('button', { name: CONFIRM }))
}

test('the button comes after "Se déconnecter"', async () => {
  open('/vehicules')
  await findTitle('Mes véhicules')

  const remove = await screen.findByRole('button', { name: REMOVE })
  const logout = screen.getByRole('button', { name: 'Se déconnecter' })
  expect(logout.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('the button opens an alert dialog with its title, its text and two buttons', async () => {
  await openDialog()

  const shown = dialog()
  expect(shown).toHaveAccessibleDescription(TEXT)
  expect(within(shown).getByRole('button', { name: 'Annuler' })).toBeEnabled()
  expect(within(shown).getByRole('button', { name: CONFIRM })).toBeEnabled()
  expect(deleteAccountRequests).toEqual([])
})

test('"Annuler" closes the dialog, deletes nothing, and gives the focus back to the button', async () => {
  const { button } = await openDialog()

  fireEvent.click(within(dialog()).getByRole('button', { name: 'Annuler' }))

  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
  expect(button).toHaveFocus()
  expect(deleteAccountRequests).toEqual([])
})

test('while deleting, the confirm button is disabled and the dialog cannot close', async () => {
  server.answerDeleteAccount('pending')
  await openDialog()

  confirm()

  const deleting = await within(dialog()).findByRole('button', { name: 'Suppression…' })
  expect(deleting).toBeDisabled()
  expect(within(dialog()).getByRole('button', { name: 'Annuler' })).toBeDisabled()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(dialog()).toBeInTheDocument()
  expect(deleteAccountRequests).toEqual([{ owner: 'fictitious-user', body: null }])
})

test('once deleted, the user is logged out and "/" says so in a status', async () => {
  const { router } = await openDialog()

  confirm()

  expect(await findTitle(WELCOME)).toBeVisible()
  expect(router.state.location.pathname).toBe('/')
  expect(screen.getByRole('status')).toHaveTextContent(DELETED)
  expect(signOuts).toEqual(['local'])
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  expect(deleteAccountRequests).toEqual([{ owner: 'fictitious-user', body: null }])
})

test('a sign-in too old: the dialog asks to sign in again, and "Se reconnecter" does it', async () => {
  server.answerDeleteAccount({ status: 403, body: { error: 'reauthentication_needed' } })
  const { router } = await openDialog()

  confirm()

  expect(await within(dialog()).findByText(REAUTHENTICATE)).toBeVisible()
  expect(signOuts).toEqual([])
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Se reconnecter' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(router.state.location.pathname).toBe('/connexion')
  expect(signOuts).toEqual(['local'])
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})

test.each([
  ['a processing vehicle', { status: 409, body: { error: 'processing' } } as const, PROCESSING],
  ['another account', { status: 409, body: { error: 'wrong_user' } } as const, UNEXPECTED],
  ['no network', 'offline' as const, NETWORK],
  ['a server error', { status: 500, body: { error: 'unexpected' } } as const, UNEXPECTED],
  [
    'payments unavailable',
    { status: 503, body: { error: 'payments_unavailable' } } as const,
    'Le paiement est momentanément indisponible. Réessayez plus tard.',
  ],
])(
  '%s: the dialog closes, the user stays signed in, and the page says why',
  async (_, answer, message) => {
    server.answerDeleteAccount(answer)
    const { router } = await openDialog()

    confirm()

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/vehicules')
    expect(screen.getByRole('button', { name: REMOVE })).toBeEnabled()
    expect(signOuts).toEqual([])
    expect(localStorage.getItem(SESSION_KEY)).not.toBeNull()
  },
)

test('only an unexpected answer is reported, with its status only', async () => {
  server.answerDeleteAccount({ status: 500, body: { error: 'unexpected' } })
  await openDialog()

  confirm()

  await screen.findByRole('alert')
  expect(vi.mocked(reportError).mock.calls).toEqual([
    [new Error('Unexpected answer: delete account 500')],
  ])
})
