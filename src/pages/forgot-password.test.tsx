import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { refusal, requests, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const EMAIL = 'owner@example.test'
const SENT =
  'Si un compte existe avec cette adresse, un email vient d’être envoyé. Ouvrez le lien qu’il contient pour choisir un nouveau mot de passe.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  // The clock still runs, so that the tests can wait.
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const email = () => screen.getByLabelText('Email')
const send = () => screen.getByRole('button', { name: /^Recevoir un lien/ })

async function askFor(address: string) {
  open('/mot-de-passe-oublie')
  await findTitle('Mot de passe oublié')
  fireEvent.change(email(), { target: { value: address } })
  fireEvent.click(send())
}

test('a valid address gets the message, then the button waits before another email', async () => {
  await askFor(` ${EMAIL} `)

  expect(await screen.findByText(SENT)).toBeVisible()
  expect(await findTitle('Mot de passe oublié')).toBeVisible()
  expect(email()).toHaveAttribute('autocomplete', 'email')
  expect(requests).toEqual([
    {
      path: '/recover',
      redirectTo: `${window.location.origin}/nouveau-mot-de-passe`,
      body: expect.objectContaining({ email: EMAIL }),
    },
  ])
  expect(send()).toBeDisabled()
  await act(() => vi.advanceTimersByTimeAsync(61_000))
  expect(send()).toBeEnabled()
})

test.each([
  refusal(429, 'over_email_send_rate_limit'),
  refusal(400, 'email_address_not_authorized'),
  refusal(500, 'unexpected_failure', 'Error sending recovery email'),
])('the answer %j shows the same message', async (answer) => {
  server.answer(answer)
  await askFor(EMAIL)

  expect(await screen.findByText(SENT)).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test.each([
  ['offline' as const, 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'],
  [
    refusal(429, 'over_request_rate_limit'),
    'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
  ],
  [refusal(500, 'unexpected_failure'), 'Une erreur est survenue. Réessayez.'],
])('the refusal %j shows its message', async (answer, message) => {
  server.answer(answer)
  await askFor(EMAIL)

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByText(SENT)).not.toBeInTheDocument()
})

test('an invalid address sends no request', async () => {
  await askFor('owner')

  expect(email()).toHaveFocus()
  expect(email()).toHaveAccessibleDescription('Saisissez une adresse email valide.')
  expect(requests).toEqual([])
})

test('the button says that the request runs', async () => {
  server.answer('pending')
  await askFor(EMAIL)

  expect(await screen.findByRole('button', { name: 'Envoi en cours…' })).toBeDisabled()
})

test('after a failure, the user can try again at once', async () => {
  server.answer('offline')
  await askFor(EMAIL)
  await screen.findByRole('alert')

  server.answer({ status: 200, body: {} })
  fireEvent.click(send())
  expect(await screen.findByText(SENT)).toBeVisible()
})
