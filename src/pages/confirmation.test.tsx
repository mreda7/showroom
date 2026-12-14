import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { openSession, refusal, requests, SESSION_KEY, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const LINK = '/confirmation#token_hash=opaque-hash&type=email'
const EXPIRED = 'Ce lien n’est plus valable'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const confirm = () => screen.findByRole('button', { name: 'Confirmer mon adresse' })

async function expectExpired() {
  expect(await findTitle(EXPIRED)).toBeVisible()
  expect(screen.getByRole('main')).toHaveTextContent(
    'Demandez-en un nouveau. S’il a déjà servi, connectez-vous.',
  )
  expect(screen.getByRole('link', { name: 'Recevoir un nouveau lien' })).toHaveAttribute(
    'href',
    '/verifier-email',
  )
  expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion')
}

test('opening the link consumes nothing, and removes the token from the address', async () => {
  const router = open(LINK)

  expect(await confirm()).toBeVisible()
  expect(router.state.location).toMatchObject({ pathname: '/confirmation', hash: '' })
  expect(router.state.historyAction).toBe('REPLACE')
  expect(requests).toEqual([])
})

test('the button confirms the address once, and leads to the login without a session', async () => {
  server.acceptToken()
  const router = open(LINK)
  const button = await confirm()
  fireEvent.click(button)
  fireEvent.click(button)

  expect(await findTitle('Connexion')).toBeVisible()
  expect(screen.getByText('Votre adresse est confirmée. Connectez-vous.')).toBeVisible()
  expect(router.state.location.pathname).toBe('/connexion')
  expect(requests).toMatchObject([
    { path: '/verify', body: { token_hash: 'opaque-hash', type: 'email' } },
  ])
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})

test('the session of this browser stays as it was', async () => {
  openSession()
  const before = localStorage.getItem(SESSION_KEY)
  server.acceptToken()
  open(LINK)
  fireEvent.click(await confirm())

  // The login page sends a signed-in user to the application.
  await findTitle('Nouveau véhicule')
  expect(localStorage.getItem(SESSION_KEY)).toBe(before)
})

test('the button says that the check runs', async () => {
  server.answer('pending')
  open(LINK)
  fireEvent.click(await confirm())

  expect(await screen.findByRole('button', { name: 'Vérification en cours…' })).toBeDisabled()
})

test.each([
  '/confirmation',
  '/confirmation#token_hash=opaque-hash',
  '/confirmation#type=email',
  '/confirmation#token_hash=&type=email',
  '/confirmation#token_hash=opaque-hash&type=recovery',
  '/confirmation#%E0%A4%A',
])('%s is not a valid link', async (address) => {
  open(address)

  await expectExpired()
  expect(requests).toEqual([])
})

test.each([refusal(403, 'otp_expired'), refusal(400, 'validation_failed')])(
  'the refusal %j means that the link is not valid any more',
  async (answer) => {
    server.answer(answer)
    open(LINK)
    fireEvent.click(await confirm())

    await expectExpired()
    expect(await findTitle(EXPIRED)).toHaveFocus()
  },
)

test.each([
  ['offline' as const, 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'],
  [
    refusal(429, 'over_request_rate_limit'),
    'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
  ],
  [refusal(500, 'unexpected_failure'), 'Une erreur est survenue. Réessayez.'],
])('after %j, the link stays usable', async (answer, message) => {
  server.answer(answer)
  open(LINK)
  fireEvent.click(await confirm())

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  server.acceptToken()
  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))
  expect(await findTitle('Connexion')).toBeVisible()
  expect(requests).toHaveLength(2)
})

test('another link opened in the same tab replaces the first one', async () => {
  server.answer(refusal(403, 'otp_expired'))
  const router = open(LINK)
  fireEvent.click(await confirm())
  await expectExpired()

  server.acceptToken()
  await act(() => router.navigate('/confirmation#token_hash=second-hash&type=email'))
  fireEvent.click(await confirm())
  await findTitle('Connexion')
  expect(requests.at(-1)).toMatchObject({ body: { token_hash: 'second-hash' } })
})
