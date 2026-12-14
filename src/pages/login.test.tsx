import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { openSession, refusal, requests, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const EMAIL = 'owner@example.test'
const REFUSED =
  'Connexion refusée. Vérifiez votre email et votre mot de passe, et que votre adresse a bien été confirmée.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const email = () => screen.getByLabelText('Email')
const password = () => screen.getByLabelText('Mot de passe')

async function submit({ address = EMAIL, secret = 'short' } = {}) {
  const router = open('/connexion')
  await findTitle('Connexion')
  fireEvent.change(email(), { target: { value: address } })
  fireEvent.change(password(), { target: { value: secret } })
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
  return router
}

test('the screen has its fields and its links', async () => {
  open('/connexion')
  await findTitle('Connexion')

  expect(email()).toHaveAttribute('autocomplete', 'email')
  expect(password()).toHaveAttribute('autocomplete', 'current-password')
  expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toHaveAttribute(
    'href',
    '/mot-de-passe-oublie',
  )
  expect(
    screen.getByRole('link', { name: 'Pas encore de compte ? Créer mon garage' }),
  ).toHaveAttribute('href', '/inscription')
  expect(screen.queryByRole('link', { name: /^Renvoyer/ })).not.toBeInTheDocument()
})

test('correct credentials open the application, whatever the length of the password', async () => {
  server.acceptToken()
  const router = await submit({ address: ` ${EMAIL} ` })

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(requests).toMatchObject([{ path: '/token', body: { email: EMAIL, password: 'short' } }])
})

test.each([
  refusal(400, 'invalid_credentials', 'Invalid login credentials'),
  refusal(400, 'email_not_confirmed', 'Email not confirmed'),
  refusal(403, 'user_banned', 'User is banned'),
])('the refusal %j shows the same message, with the same links', async (answer) => {
  server.answer(answer)
  await submit()

  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED)
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'Renvoyer l’email de confirmation',
    'Mot de passe oublié ?',
    'Pas encore de compte ? Créer mon garage',
  ])
  expect(screen.getByRole('link', { name: /^Renvoyer/ })).toHaveAttribute('href', '/verifier-email')
  expect(email()).toHaveValue(EMAIL)
  expect(password()).toHaveValue('')
  expect(password()).toHaveFocus()
  expect(reportError).not.toHaveBeenCalled()
})

test.each([
  [
    refusal(429, 'over_request_rate_limit'),
    'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
    0,
  ],
  ['offline' as const, 'Connexion impossible. Vérifiez votre réseau, puis réessayez.', 0],
  [refusal(500, 'unexpected_failure', EMAIL), 'Une erreur est survenue. Réessayez.', 1],
])('the refusal %j shows its message', async (answer, message, reports) => {
  server.answer(answer)
  await submit()

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByRole('link', { name: /^Renvoyer/ })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Se connecter' })).toBeEnabled()
  expect(reportError).toHaveBeenCalledTimes(reports)
  expect(String(vi.mocked(reportError).mock.lastCall?.[0])).not.toContain(EMAIL)
})

test('an invalid address and an empty password are refused before any request', async () => {
  await submit({ address: 'owner', secret: '' })

  expect(email()).toHaveFocus()
  expect(email()).toHaveAccessibleDescription('Saisissez une adresse email valide.')
  expect(password()).toHaveAccessibleDescription('Saisissez votre mot de passe.')
  expect(requests).toEqual([])
})

test('a double tap sends one request, and the button says what happens', async () => {
  server.answer('pending')
  await submit()

  const button = await screen.findByRole('button', { name: 'Connexion en cours…' })
  expect(button).toBeDisabled()
  fireEvent.submit(email())
  await vi.waitFor(() => expect(requests).toHaveLength(1))
})

test.each(['/connexion', '/mot-de-passe-oublie'])(
  'a signed-in user on %s lands in the application',
  async (address) => {
    openSession()
    const router = open(address)

    expect(await findTitle('Nouveau véhicule')).toBeVisible()
    expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  },
)
