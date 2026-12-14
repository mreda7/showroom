import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { supabase } from '@/lib/supabase'
import { openSession, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const FORMS = [
  ['/connexion', 'Connexion', 'Se connecter'],
  ['/inscription', 'Créer mon garage', 'Créer mon compte'],
] as const
const GOOGLE = 'Continuer avec Google'
const CANCELLED = 'Connexion avec Google annulée.'
const FAILED = 'La connexion avec Google a échoué. Réessayez.'
const DISPOSABLE = 'Cette adresse email n’est pas acceptée. Utilisez une adresse email permanente.'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const findGoogle = () => screen.findByRole('button', { name: GOOGLE })

/** The client would leave the page, which jsdom cannot do. */
const stubLeaving = () =>
  vi
    .spyOn(supabase.auth, 'signInWithOAuth')
    .mockResolvedValue({ data: { provider: 'google', url: '', flowId: null }, error: null })

test.each(FORMS)('%s offers Google when the project does', async (address, title, submit) => {
  server.offerGoogle()
  open(address)
  await findTitle(title)

  const google = await findGoogle()
  expect(google).toBeEnabled()
  expect(google).toHaveAttribute('type', 'button')
  expect(google.querySelector('img')).toHaveAttribute('src', '/google.svg')
  expect(screen.getByRole('button', { name: submit })).toBeEnabled()
})

test.each([
  ['an inactive provider', false],
  ['no network', 'offline' as const],
  ['a refusal', { status: 500, body: {} }],
  ['an unknown answer', { status: 200, body: null }],
  ['another type', { status: 200, body: { external: { google: 'true' } } }],
])('%s hides the button, and the form stays', async (_case, answer) => {
  server.offerGoogle(answer)
  for (const [address, title, submit] of FORMS) {
    open(address)
    await findTitle(title)
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(screen.queryByRole('button', { name: GOOGLE })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: submit })).toBeEnabled()
  }
})

test.each(FORMS)(
  '%s leaves for Google and asks to come back to itself',
  async (address, _title, submit) => {
    const leave = stubLeaving()
    server.offerGoogle()
    open(address)
    fireEvent.click(await findGoogle())

    expect(await screen.findByRole('button', { name: 'Ouverture de Google…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: submit })).toBeDisabled()
    expect(leave.mock.calls).toEqual([
      [
        {
          provider: 'google',
          options: { redirectTo: `${window.location.origin}${address}` },
        },
      ],
    ])
  },
)

test('the buttons work again when the browser goes back to the same page', async () => {
  stubLeaving()
  server.offerGoogle()
  open('/connexion')
  fireEvent.click(await findGoogle())
  await screen.findByRole('button', { name: 'Ouverture de Google…' })

  fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
  expect(await findGoogle()).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Se connecter' })).toBeEnabled()
})

test('a departure that fails says so, and the buttons work again', async () => {
  vi.spyOn(supabase.auth, 'signInWithOAuth').mockRejectedValue(new Error('No storage'))
  server.offerGoogle()
  open('/inscription')
  fireEvent.click(await findGoogle())

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(await findGoogle()).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Créer mon compte' })).toBeEnabled()
})

test('Google cannot be opened while the form is sent', async () => {
  server.offerGoogle()
  server.answer('pending')
  open('/connexion')
  const google = await findGoogle()
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.test' } })
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'ten characters' } })
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }))

  await screen.findByRole('button', { name: 'Connexion en cours…' })
  expect(google).toBeDisabled()
})

/** As the auth server sends it: the same values twice. */
const refused = (values: Record<string, string>) => {
  const text = new URLSearchParams(values).toString()
  return `?${text}#${text}&sb=`
}

const RETURNS: [string, string, string][] = [
  ['a cancellation', refused({ error: 'access_denied' }), CANCELLED],
  ['a cancellation in the fragment only', '#error=access_denied', CANCELLED],
  [
    'a disposable address',
    refused({
      error: 'invalid_request',
      error_code: 'unknown',
      error_description: 'disposable_email_domain',
    }),
    DISPOSABLE,
  ],
  [
    'a closed sign-up, which the server also calls access_denied',
    refused({ error: 'access_denied', error_code: 'signup_disabled' }),
    FAILED,
  ],
  ['a server error', refused({ error: 'server_error', error_code: 'unexpected_failure' }), FAILED],
  ['a code that the client could not use', '?code=opaque-code', FAILED],
]

test.each(FORMS.flatMap(([address, title]) => RETURNS.map((row) => [address, title, ...row])))(
  '%s (%s): %s shows its message and leaves the address',
  async (address, title, _case, suffix, message) => {
    server.offerGoogle()
    const router = open(`${address}${suffix}`)

    expect(await findTitle(title)).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(router.state.location).toMatchObject({ pathname: address, search: '', hash: '' })
    expect(await findGoogle()).toBeEnabled()
  },
)

test('a forged description is never displayed', async () => {
  const forged = 'Appelez le 0 800 000 000 <img src=x>'
  open(`/connexion${refused({ error: forged, error_code: forged, error_description: forged })}`)

  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED)
  expect(document.body.innerHTML).not.toContain('0 800')
})

test('the message goes away with the next attempt', async () => {
  open('/connexion?error=access_denied')
  expect(await screen.findByRole('alert')).toHaveTextContent(CANCELLED)

  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
  expect(screen.queryByText(CANCELLED)).not.toBeInTheDocument()
})

test('other values in the address are not a return from Google', async () => {
  const router = open('/inscription?utm_source=flyer')
  await findTitle('Créer mon garage')

  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(router.state.location.search).toBe('?utm_source=flyer')
})

test('an error that opens the home page shows on the login page', async () => {
  const router = open(`/${refused({ error: 'invalid_request', error_code: 'bad_oauth_state' })}`)

  expect(await findTitle('Connexion')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent(FAILED)
  expect(router.state.location).toMatchObject({ pathname: '/connexion', search: '', hash: '' })
})

test.each([
  ['Garage Test', 'Nouveau véhicule', '/vehicules/nouveau'],
  [null, 'Nom de votre garage', '/nom-du-garage'],
])('with the garage name %s, a signed-in return opens "%s"', async (name, title, address) => {
  server.setGarage(name)
  openSession()
  const router = open('/connexion?code=opaque-code')

  expect(await findTitle(title)).toBeVisible()
  expect(router.state.location).toMatchObject({ pathname: address, search: '' })
})
