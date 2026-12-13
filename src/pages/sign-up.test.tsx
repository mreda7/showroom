import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { reportError } from '@/lib/monitoring'
import { refusal, requests, SESSION_KEY, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

vi.mock(import('@/lib/monitoring'), async (original) => ({
  ...(await original()),
  reportError: vi.fn(),
}))

const EMAIL = 'owner@example.test'
const PASSWORD = 'ten characters'
const NETWORK = 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(reportError).mockClear()
})

const garage = () => screen.getByLabelText('Nom du garage')
const email = () => screen.getByLabelText('Email')
const password = () => screen.getByLabelText('Mot de passe')

async function submit({ name = 'Garage Test', address = EMAIL, secret = PASSWORD } = {}) {
  const router = open('/inscription')
  await findTitle('Créer mon garage')
  fireEvent.change(garage(), { target: { value: name } })
  fireEvent.change(email(), { target: { value: address } })
  fireEvent.change(password(), { target: { value: secret } })
  fireEvent.click(screen.getByRole('button', { name: 'Créer mon compte' }))
  return router
}

async function expectCheckYourEmail(router: Awaited<ReturnType<typeof submit>>) {
  expect(await findTitle('Vérifiez vos emails')).toHaveFocus()
  expect(router.state.location).toMatchObject({
    pathname: '/verifier-email',
    search: '',
    hash: '',
    state: null,
  })
  expect(screen.getByRole('main')).toHaveTextContent(
    `Si cette adresse peut être utilisée, un email vient d’être envoyé à ${EMAIL}. Ouvrez le lien qu’il contient pour activer votre compte.`,
  )
  expect(document.title).not.toContain(EMAIL)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(reportError).not.toHaveBeenCalled()
}

test('the fields help the browser to fill them in', async () => {
  open('/inscription')
  await findTitle('Créer mon garage')

  expect(garage()).toHaveAttribute('autocomplete', 'organization')
  expect(email()).toHaveAttribute('autocomplete', 'email')
  expect(password()).toHaveAttribute('autocomplete', 'new-password')
  expect(password()).toHaveAccessibleDescription('10 caractères au minimum.')
})

test('valid fields lead to "Vérifiez vos emails", without a session', async () => {
  server.acceptSignUp()
  const router = await submit({ name: '  Garage Test ', address: ` ${EMAIL} ` })

  await expectCheckYourEmail(router)
  expect(requests).toEqual([
    {
      path: '/signup',
      redirectTo: `${window.location.origin}/confirmation`,
      body: expect.objectContaining({
        email: EMAIL,
        password: PASSWORD,
        data: { garage_name: 'Garage Test' },
      }),
    },
  ])
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})

test.each([
  ['user_already_exists', refusal(422, 'user_already_exists')],
  ['email_exists', refusal(422, 'email_exists')],
  ['over_email_send_rate_limit', refusal(429, 'over_email_send_rate_limit')],
  ['email_address_not_authorized', refusal(400, 'email_address_not_authorized')],
  ['a sending failure', refusal(500, 'unexpected_failure', 'Error sending confirmation email')],
])('%s shows the same screen as a success', async (_case, answer) => {
  server.answer(answer)
  await expectCheckYourEmail(await submit())
})

test.each([
  ['an empty name', { name: '  ' }, garage, 'Indiquez le nom de votre garage.'],
  ['a long name', { name: 'a'.repeat(81) }, garage, '80 caractères au maximum.'],
  ['an address without domain', { address: 'a@b' }, email, 'Saisissez une adresse email valide.'],
  ['a short password', { secret: 'é'.repeat(9) }, password, '10 caractères au minimum.'],
  ['a long password', { secret: 'é'.repeat(37) }, password, 'Ce mot de passe est trop long.'],
])('%s is refused before any request', async (_case, values, field, message) => {
  await submit(values)

  expect(field()).toHaveFocus()
  expect(field()).toBeInvalid()
  expect(field()).toHaveAccessibleDescription(message)
  expect(requests).toEqual([])
})

test.each([
  { name: 'é'.repeat(80) },
  { name: '🚗'.repeat(80) },
  { secret: 'é'.repeat(10) },
  { secret: 'é'.repeat(36) },
])('the longest and shortest values are accepted', async (values) => {
  server.acceptSignUp()
  await submit(values)

  expect(await findTitle('Vérifiez vos emails')).toBeVisible()
})

test('each invalid field shows its message, and the first one has the focus', async () => {
  await submit({ name: '', address: '', secret: '' })

  expect(garage()).toHaveFocus()
  expect(garage()).toHaveAccessibleDescription('Indiquez le nom de votre garage.')
  expect(email()).toHaveAccessibleDescription('Saisissez une adresse email valide.')
  expect(password()).toHaveAccessibleDescription('10 caractères au minimum.')
  for (const field of [garage(), email(), password()]) expect(field).toBeInvalid()
})

test('a double tap sends one request, and the button says what happens', async () => {
  server.answer('pending')
  await submit()

  const button = await screen.findByRole('button', { name: 'Création du compte…' })
  expect(button).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('Création du compte…')
  fireEvent.click(button)
  fireEvent.submit(garage())
  await vi.waitFor(() => expect(requests).toHaveLength(1))
})

test.each([
  [
    refusal(400, 'hook_error', 'disposable_email_domain'),
    email,
    'Cette adresse email n’est pas acceptée. Utilisez une adresse email permanente.',
  ],
  [refusal(422, 'weak_password'), password, 'Choisissez un mot de passe plus difficile à deviner.'],
  [refusal(400, 'email_address_invalid'), email, 'Saisissez une adresse email valide.'],
])('the refusal %j shows under its field', async (answer, field, message) => {
  server.answer(answer)
  await submit()

  await vi.waitFor(() => expect(field()).toHaveAccessibleDescription(message))
  expect(field()).toHaveFocus()
  expect(garage()).toHaveValue('Garage Test')
  expect(email()).toHaveValue(EMAIL)
  expect(reportError).not.toHaveBeenCalled()
})

test.each([
  [
    refusal(429, 'over_request_rate_limit'),
    'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
    0,
  ],
  ['offline' as const, NETWORK, 0],
  [refusal(500, 'unexpected_failure'), 'Une erreur est survenue. Réessayez.', 1],
  [refusal(422, 'signup_disabled'), 'Une erreur est survenue. Réessayez.', 1],
])('the refusal %j shows above the button', async (answer, message, reports) => {
  server.answer(answer)
  await submit()

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(garage()).toHaveValue('Garage Test')
  expect(email()).toHaveValue(EMAIL)
  expect(screen.getByRole('button', { name: 'Créer mon compte' })).toBeEnabled()
  expect(reportError).toHaveBeenCalledTimes(reports)
})

test('the report of an unexpected answer holds no text of the server', async () => {
  server.answer(refusal(500, 'unexpected_failure', `Unable to save ${EMAIL}`))
  await submit()
  await screen.findByRole('alert')

  expect(String(vi.mocked(reportError).mock.lastCall?.[0])).not.toContain(EMAIL)
})
