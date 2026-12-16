import { act, fireEvent, screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import { openSession } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const WELCOME = 'Du parking au showroom en 2 minutes.'

test('a visitor sees the welcome screen, without the tabs', async () => {
  open('/')

  expect(await findTitle(WELCOME)).toBeVisible()
  expect(document.title).toBe(`${WELCOME} · ShowroomFlash`)
  for (const name of ['Photographiez', 'Décor showroom', 'Annonce prête']) {
    expect(screen.getByRole('heading', { level: 2, name })).toBeVisible()
  }
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
})

test('"Commencer" leads to sign-up', async () => {
  const router = open('/')

  fireEvent.click(await screen.findByRole('link', { name: 'Commencer' }))
  expect(await findTitle('Créer mon garage')).toHaveFocus()
  expect(router.state.location.pathname).toBe('/inscription')
})

test('"Essayer avec 1 photo", under "Commencer", leads to the demo without any parameter', async () => {
  const router = open('/')

  const start = await screen.findByRole('link', { name: 'Commencer' })
  const demo = screen.getByRole('link', { name: 'Essayer avec 1 photo' })
  const login = screen.getByRole('link', { name: 'Déjà inscrit ? Se connecter' })
  expect(demo).toHaveAttribute('href', '/essai')
  expect(start.compareDocumentPosition(demo)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(demo.compareDocumentPosition(login)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

  fireEvent.click(demo)
  expect(await findTitle('Essayer avec 1 photo')).toHaveFocus()
  expect(router.state.location).toMatchObject({ pathname: '/essai', search: '' })
})

test('Back moves the focus to the title, but the first page leaves it alone', async () => {
  const router = open('/inscription')
  expect(await findTitle('Créer mon garage')).not.toHaveFocus()
  fireEvent.click(screen.getByRole('link', { name: 'Déjà inscrit ? Se connecter' }))
  expect(await findTitle('Connexion')).toHaveFocus()

  await act(() => router.navigate(-1))
  expect(await findTitle('Créer mon garage')).toHaveFocus()
})

test.each(['/', '/inscription'])('%s has a link to the login page', async (address) => {
  const router = open(address)

  fireEvent.click(await screen.findByRole('link', { name: 'Déjà inscrit ? Se connecter' }))
  expect(await findTitle('Connexion')).toBeVisible()
  expect(router.state.location.pathname).toBe('/connexion')
})

test.each(['/', '/inscription'])(
  'a signed-in user on %s lands on the new vehicle, and never sees the page',
  async (address) => {
    openSession()
    const router = open(address)

    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
    expect(await findTitle('Nouveau véhicule')).toBeVisible()
    expect(router.state.location.pathname).toBe('/vehicules/nouveau')
  },
)

test('the link of an email that opens the home page leads to the confirmation', async () => {
  const router = open('/#token_hash=opaque-hash&type=email')

  expect(await findTitle('Confirmez votre adresse')).toBeVisible()
  expect(router.state.location).toMatchObject({ pathname: '/confirmation', hash: '' })
})
