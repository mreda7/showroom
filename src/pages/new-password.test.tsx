import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import {
  openSession,
  refusal,
  replaceSession,
  requests,
  SESSION_KEY,
  signOuts,
  startAuthServer,
} from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const PAGE = '/nouveau-mot-de-passe'
const LINK = `${PAGE}#token_hash=opaque-hash&type=recovery`
const EXPIRED = 'Ce lien n’est plus valable'
const NEW = 'Nouveau mot de passe'
const PASSWORD = 'ten characters'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const proceed = () => screen.findByRole('button', { name: 'Continuer' })
const password = () => screen.getByLabelText(NEW)

async function openForm() {
  server.acceptToken()
  const router = open(LINK)
  fireEvent.click(await proceed())
  await findTitle(NEW)
  requests.length = 0
  return router
}

function save(value = PASSWORD) {
  fireEvent.change(password(), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
}

async function expectExpired() {
  expect(await findTitle(EXPIRED)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Demander un nouveau lien' })).toHaveAttribute(
    'href',
    '/mot-de-passe-oublie',
  )
}

test.each([LINK, '/#token_hash=opaque-hash&type=recovery'])(
  'opening %s consumes nothing, and removes the token from the address',
  async (address) => {
    const router = open(address)

    expect(await proceed()).toBeVisible()
    expect(router.state.location).toMatchObject({ pathname: PAGE, hash: '' })
    expect(requests).toEqual([])
  },
)

test('the button uses the link once, then the form changes the password', async () => {
  server.acceptToken()
  const router = open(LINK)
  const button = await proceed()
  fireEvent.click(button)
  fireEvent.click(button)
  await findTitle(NEW)
  expect(password()).toHaveAttribute('autocomplete', 'new-password')
  expect(password()).toHaveAccessibleDescription('10 caractères au minimum.')
  save()

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(requests).toMatchObject([
    { path: '/verify', body: { token_hash: 'opaque-hash', type: 'recovery' } },
    { path: '/user', body: { password: PASSWORD } },
  ])
  // The server closes the other sessions itself.
  expect(signOuts).toEqual([])
  expect(localStorage.getItem(SESSION_KEY)).not.toBeNull()

  cleanup()
  open('/vehicules')
  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test.each(['/', '/vehicules', '/connexion', '/verifier-email', '/confirmation', '/inconnu', PAGE])(
  'an unfinished recovery only shows the form, after a reload on %s',
  async (address) => {
    await openForm()
    cleanup()

    const router = open(address)
    expect(await findTitle(NEW)).toBeVisible()
    expect(password()).toBeVisible()
    expect(router.state.location.pathname).toBe(PAGE)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  },
)

test('the form leaves when another account replaces the recovery', async () => {
  const router = await openForm()
  fireEvent.change(password(), { target: { value: PASSWORD } })
  await act(() => replaceSession(server, 'other-user'))

  expect(await findTitle('Nouveau véhicule')).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  expect(requests).toEqual([])

  cleanup()
  open('/vehicules')
  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test('the password of another account never changes, even before the page knows', async () => {
  await openForm()
  // Written by another tab, whose message has not arrived yet.
  openSession({ user: { id: 'other-user', aud: 'authenticated', email: 'other@example.test' } })
  save()

  expect(await screen.findByRole('alert')).toHaveTextContent('Une erreur est survenue. Réessayez.')
  expect(requests).toEqual([])
  expect(localStorage.getItem(SESSION_KEY)).toContain('other-user')
})

test('a late refusal does not close the session of the account that came next', async () => {
  await openForm()
  const answerRequest = server.holdNextRequest(refusal(403, 'session_not_found'))
  save()
  await vi.waitFor(() => expect(requests).toHaveLength(1))
  // The shortcut of an old session removes it without asking the server.
  openSession({
    user: { id: 'other-user', aud: 'authenticated', email: 'other@example.test' },
    expires_at: 1,
  })
  await act(async () => {
    answerRequest()
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  expect(localStorage.getItem(SESSION_KEY)).toContain('other-user')
})

test('"Annuler" signs out, and the recovery is over', async () => {
  const router = await openForm()
  fireEvent.click(screen.getByRole('button', { name: 'Annuler' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(router.state.location.pathname).toBe('/connexion')
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  expect(signOuts).toEqual(['local'])

  cleanup()
  openSession()
  open('/vehicules')
  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test.each([PAGE, `${PAGE}#token_hash=opaque-hash&type=email`, `${PAGE}#token_hash=&type=recovery`])(
  '%s is not a valid link',
  async (address) => {
    open(address)

    await expectExpired()
    expect(requests).toEqual([])
  },
)

test.each([refusal(403, 'otp_expired'), refusal(400, 'validation_failed')])(
  'the refusal %j means that the link is not valid any more',
  async (answer) => {
    server.answer(answer)
    open(LINK)
    fireEvent.click(await proceed())

    await expectExpired()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  },
)

test('a used link leads back to the recovery that it started', async () => {
  await openForm()
  cleanup()

  server.answer(refusal(403, 'otp_expired'))
  open(LINK)
  fireEvent.click(await proceed())
  expect(await findTitle(NEW)).toBeVisible()
})

test('after a network failure, the link stays usable', async () => {
  server.answer('offline')
  open(LINK)
  fireEvent.click(await proceed())

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Connexion impossible. Vérifiez votre réseau, puis réessayez.',
  )
  server.acceptToken()
  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }))
  expect(await findTitle(NEW)).toBeVisible()
})

test.each([
  ['é'.repeat(9), '10 caractères au minimum.'],
  ['é'.repeat(37), 'Ce mot de passe est trop long.'],
])('the password %s is refused before any request', async (value, message) => {
  await openForm()
  save(value)

  expect(password()).toHaveFocus()
  expect(password()).toBeInvalid()
  expect(password()).toHaveAccessibleDescription(message)
  expect(requests).toEqual([])
})

test.each([
  ['same_password', 'Choisissez un mot de passe différent de l’ancien.'],
  ['weak_password', 'Choisissez un mot de passe plus difficile à deviner.'],
])('the refusal %s shows under the field', async (code, message) => {
  await openForm()
  server.answer(refusal(422, code))
  save()

  await vi.waitFor(() => expect(password()).toHaveAccessibleDescription(message))
  expect(signOuts).toEqual([])
})

test.each([
  ['offline' as const, 'Connexion impossible. Vérifiez votre réseau, puis réessayez.'],
  [
    refusal(429, 'over_request_rate_limit'),
    'Trop de tentatives. Patientez quelques minutes, puis réessayez.',
  ],
  [refusal(500, 'unexpected_failure'), 'Une erreur est survenue. Réessayez.'],
])('the refusal %j shows, and the form stays', async (answer, message) => {
  await openForm()
  server.answer(answer)
  save()

  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(password()).toHaveValue(PASSWORD)
  expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled()
})

test.each([refusal(401, 'reauthentication_needed'), refusal(403, 'session_not_found')])(
  'when the recovery is too old (%j), another link is needed',
  async (answer) => {
    await openForm()
    server.answer(answer)
    save()

    await expectExpired()
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  },
)

test('the button says that the request runs', async () => {
  await openForm()
  server.answer('pending')
  save()

  expect(await screen.findByRole('button', { name: 'Enregistrement en cours…' })).toBeDisabled()
})
