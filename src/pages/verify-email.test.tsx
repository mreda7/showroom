import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { refusal, requests, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const EMAIL = 'owner@example.test'
const SENT = 'Si un compte attend une confirmation, un nouvel email vient d’être envoyé.'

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

const resend = () => screen.getByRole('button', { name: /^Renvoyer l’email/ })

const wait = (seconds: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000)
  })

async function arriveFromSignUp() {
  const router = open('/inscription')
  await findTitle('Créer mon garage')
  server.acceptSignUp()
  for (const [label, value] of [
    ['Nom du garage', 'Garage Test'],
    ['Email', EMAIL],
    ['Mot de passe', 'ten characters'],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Créer mon compte' }))
  await findTitle('Vérifiez vos emails')
  requests.length = 0
  server.answer({ status: 200, body: {} })
  return router
}

async function askFor(email: string) {
  open('/verifier-email')
  await findTitle('Vérifiez vos emails')
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
  fireEvent.click(resend())
}

test('the screen says where to look, and links to the login page', async () => {
  const router = await arriveFromSignUp()

  expect(screen.getByRole('main')).toHaveTextContent(
    'Rien reçu ? Regardez dans vos spams. Si vous avez déjà un compte, connectez-vous.',
  )
  fireEvent.click(screen.getByRole('link', { name: 'connectez-vous' }))
  await findTitle('Connexion')
  expect(router.state.location.pathname).toBe('/connexion')
})

test('the sign-up also starts the delay, and a resend starts it again', async () => {
  await arriveFromSignUp()
  expect(screen.queryByLabelText('Email')).not.toBeInTheDocument()
  expect(resend()).toBeDisabled()
  expect(resend()).toHaveTextContent(/\(\d+ s\)/)

  await wait(61)
  expect(resend()).toBeEnabled()
  expect(resend()).toHaveTextContent(/^Renvoyer l’email$/)
  fireEvent.click(resend())

  await vi.waitFor(() => expect(screen.getByText(SENT)).toBeVisible())
  expect(requests).toEqual([
    {
      path: '/resend',
      redirectTo: `${window.location.origin}/confirmation`,
      body: expect.objectContaining({ type: 'signup', email: EMAIL }),
    },
  ])
  expect(resend()).toBeDisabled()
  await wait(50)
  expect(resend()).toBeDisabled()
  await wait(11)
  expect(resend()).toBeEnabled()
})

test('without an address, the screen asks for it', async () => {
  await askFor(` ${EMAIL} `)

  expect(await screen.findByText(SENT)).toBeVisible()
  expect(requests).toMatchObject([{ path: '/resend', body: { email: EMAIL } }])
  expect(resend()).toBeDisabled()
})

test('an invalid address sends no request and starts no delay', async () => {
  await askFor('owner')

  expect(screen.getByLabelText('Email')).toHaveFocus()
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
    'Saisissez une adresse email valide.',
  )
  expect(requests).toEqual([])
  expect(resend()).toBeEnabled()
})

test.each([
  refusal(422, 'user_already_exists'),
  refusal(422, 'email_exists'),
  refusal(429, 'over_email_send_rate_limit'),
  refusal(400, 'email_address_not_authorized'),
  refusal(500, 'unexpected_failure', 'Error sending confirmation email'),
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
])('the refusal %j shows, and the delay runs too', async (answer, message) => {
  server.answer(answer)
  await askFor(EMAIL)

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByText(SENT)).not.toBeInTheDocument()
  expect(resend()).toBeDisabled()
})

test('a mistyped address can be corrected with another sign-up', async () => {
  await arriveFromSignUp()

  fireEvent.click(screen.getByRole('link', { name: 'Utiliser une autre adresse' }))
  expect(await findTitle('Créer mon garage')).toBeVisible()
})
