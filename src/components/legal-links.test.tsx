import { screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { startAuthServer } from '@/test/auth-server'
import { open } from '@/test/open'

const published = vi.hoisted((): { publisher: unknown } => ({ publisher: null }))
vi.mock('@/legal/publisher', () => ({
  get PUBLISHER() {
    return published.publisher
  },
}))

const INVITATION = 'Consultez nos documents avant de créer votre compte :'
const ACCEPTANCE = 'En créant un compte, vous acceptez les conditions d’utilisation.'
const FORMS = ['/inscription', '/connexion']

beforeEach(() => {
  published.publisher = null
  startAuthServer().offerGoogle()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each(FORMS)('%s says that an account accepts the published terms', async (address) => {
  published.publisher = { name: 'Société Exemple' }
  open(address)
  expect(await screen.findByText(ACCEPTANCE)).toBeVisible()
})

test.each(FORMS)('%s asks nobody to accept terms that are not published', async (address) => {
  open(address)
  expect(await screen.findByText(INVITATION)).toBeVisible()
  expect(screen.queryByText(ACCEPTANCE)).not.toBeInTheDocument()
})

test('the login says why it links the documents', async () => {
  open('/connexion')
  expect(
    await screen.findByText('Avec Google, la première connexion crée un compte.'),
  ).toBeVisible()
})
