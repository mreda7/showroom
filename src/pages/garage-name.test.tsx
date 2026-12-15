import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { redactPath } from '@/lib/monitoring/redact'
import {
  openSession,
  profileRequests,
  replaceSession,
  SESSION_KEY,
  startAuthServer,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const TITLE = 'Nom de votre garage'
const ADDRESS = '/nom-du-garage'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  server.setGarage(null)
  openSession()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const field = () => screen.getByLabelText('Nom du garage')

async function submit(name: string) {
  const router = open(ADDRESS)
  await findTitle(TITLE)
  fireEvent.change(field(), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
  return router
}

const saves = () => profileRequests.filter(({ method }) => method === 'PATCH')
/** The checks of the name: the profile on the page of the vehicles reads more columns. */
const nameChecks = () =>
  profileRequests.filter(
    ({ method, query }) => method === 'GET' && query.get('select') === 'garage_name',
  )

test.each(['/', '/connexion', '/vehicules', '/vehicules/nouveau', ADDRESS])(
  'without a garage name, %s leads to the question, without the tabs',
  async (address) => {
    const router = open(address)

    expect(await findTitle(TITLE)).toBeVisible()
    expect(router.state.location.pathname).toBe(ADDRESS)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(field()).toHaveAttribute('autocomplete', 'organization')
    expect(field()).toHaveValue('')
  },
)

test('no page shows before the answer', async () => {
  server.setGarage({ answer: 'pending' })
  open('/vehicules')

  await vi.waitFor(() => expect(profileRequests).toHaveLength(1))
  expect(screen.getByRole('status')).toHaveTextContent('Chargement…')
  expect(screen.queryByRole('heading')).not.toBeInTheDocument()
})

test('a user with a garage name lands on the new vehicle', async () => {
  server.setGarage('Garage Test')
  const router = open(ADDRESS)

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
})

test('the name is saved, then the application opens and does not ask again', async () => {
  const router = await submit('  Garage Test ')

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(saves()).toMatchObject([{ body: { garage_name: 'Garage Test' } }])
  expect(saves()[0]?.query.get('user_id')).toBe('eq.fictitious-user')

  await act(() => router.navigate('/vehicules'))
  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test('leaving without a name asks for it again at the next start', async () => {
  open('/vehicules')
  await findTitle(TITLE)
  cleanup()

  open('/vehicules')
  expect(await findTitle(TITLE)).toBeVisible()
})

test.each([
  ['  ', 'Indiquez le nom de votre garage.'],
  ['a'.repeat(81), '80 caractères au maximum.'],
])('the name "%s" is refused before any request', async (name, message) => {
  await submit(name)

  expect(field()).toBeInvalid()
  expect(field()).toHaveFocus()
  expect(field()).toHaveAccessibleDescription(message)
  expect(saves()).toEqual([])
})

test('a double tap saves once, and the button says what happens', async () => {
  open(ADDRESS)
  await findTitle(TITLE)
  server.setGarage({ answer: 'pending' })
  fireEvent.change(field(), { target: { value: 'Garage Test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))

  expect(await screen.findByRole('button', { name: 'Enregistrement en cours…' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Se déconnecter' })).toBeDisabled()
  fireEvent.submit(field())
  await vi.waitFor(() => expect(saves()).toHaveLength(1))
})

test.each([
  ['offline' as const, 'Connexion impossible. Vérifiez votre réseau, puis réessayez.', 0],
  [
    { status: 500, body: { code: 'XX000', message: 'Garage Test' } },
    'Une erreur est survenue. Réessayez.',
    1,
  ],
  // No row was changed.
  [{ status: 200, body: [] }, 'Une erreur est survenue. Réessayez.', 1],
])('the failure %j keeps the name and the page', async (answer, message, reports) => {
  open(ADDRESS)
  await findTitle(TITLE)
  server.setGarage({ answer })
  fireEvent.change(field(), { target: { value: 'Garage Test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(field()).toHaveValue('Garage Test')
  expect(screen.getByRole('button', { name: 'Continuer' })).toBeEnabled()
  expect(reportError).toHaveBeenCalledTimes(reports)
  expect(String(vi.mocked(reportError).mock.lastCall?.[0])).not.toContain('Garage Test')
})

test.each([
  ['no network', 'offline' as const],
  ['a refusal', { status: 401, body: { code: 'PGRST301', message: 'JWT expired' } }],
  ['a missing profile', { status: 200, body: [] }],
])('with %s, the page asked for shows, and the next start checks again', async (_case, answer) => {
  server.setGarage({ answer })
  const router = open('/vehicules')

  expect(await findTitle('Mes véhicules')).toBeVisible()
  await act(() => router.navigate('/vehicules/nouveau'))
  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(nameChecks()).toHaveLength(1)
  cleanup()

  server.setGarage(null)
  open('/vehicules')
  expect(await findTitle(TITLE)).toBeVisible()
})

test('without network, the application opens at once', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  server.setGarage({ answer: 'pending' })
  open('/vehicules')

  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test('with an unreadable profile, the question still shows when asked for, and saves', async () => {
  server.setGarage({ answer: 'offline' })
  const router = open(ADDRESS)
  expect(await findTitle(TITLE)).toBeVisible()

  server.setGarage('Garage Test')
  fireEvent.change(field(), { target: { value: 'Garage Test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
})

test('a network that does not answer delays the application for a few seconds only', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.setGarage({ answer: 'pending' })
  open('/vehicules')
  await vi.waitFor(() => expect(profileRequests).toHaveLength(1))
  await act(() => vi.advanceTimersByTimeAsync(5_000))

  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test('"Se déconnecter" leaves the question', async () => {
  const router = open(ADDRESS)
  await findTitle(TITLE)
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(router.state.location.pathname).toBe('/connexion')
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})

test('another user is checked again', async () => {
  server.setGarage('Garage Test')
  open('/vehicules')
  await findTitle('Mes véhicules')
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }))
  await findTitle('Connexion')

  server.setGarage(null)
  server.acceptToken()
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'other@example.test' } })
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'ten characters' } })
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
  expect(await findTitle(TITLE)).toBeVisible()
})

test('an account that replaces another one is checked again', async () => {
  open('/vehicules')
  await findTitle(TITLE)
  server.setGarage('Garage Test')
  await act(() => replaceSession(server, 'other-user'))

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(saves()).toEqual([])
})

test('a late save does not count for the account that replaced the first one', async () => {
  open(ADDRESS)
  await findTitle(TITLE)
  const answerSave = server.holdNextSave()
  fireEvent.change(field(), { target: { value: 'Garage Test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
  await vi.waitFor(() => expect(saves()).toHaveLength(1))
  await act(() => replaceSession(server, 'other-user'))
  await vi.waitFor(() => expect(field()).toHaveValue(''))

  await act(async () => {
    answerSave()
    await Promise.resolve()
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(await findTitle(TITLE)).toBeVisible()
})

test('a name is only saved for the account that the page asked', async () => {
  open(ADDRESS)
  await findTitle(TITLE)
  // Written by another tab, whose message has not arrived yet.
  openSession({ user: { id: 'other-user', aud: 'authenticated', email: 'other@example.test' } })
  fireEvent.change(field(), { target: { value: 'Garage Test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))

  await vi.waitFor(() => expect(saves()).toHaveLength(1))
  expect(saves()[0]?.query.get('user_id')).toBe('eq.fictitious-user')
})

test('the reports keep the address of the page', () => {
  expect(redactPath(ADDRESS)).toBe(ADDRESS)
})
