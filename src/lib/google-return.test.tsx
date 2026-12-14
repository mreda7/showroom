import { render, screen } from '@testing-library/react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { refusal, requests, SESSION_KEY, startAuthServer } from '@/test/auth-server'
import { findTitle } from '@/test/open'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A client that starts on the return address, as when the browser comes back from Google. */
async function comeBack() {
  localStorage.setItem(`${SESSION_KEY}-code-verifier`, JSON.stringify('fictitious-verifier'))
  window.history.replaceState(null, '', '/inscription?code=opaque-code')
  const { routes } = await import('@/routes')
  render(<RouterProvider router={createBrowserRouter(routes)} />)
}

test.each([
  ['a first sign-in asks for the garage name', null, 'Nom de votre garage', '/nom-du-garage'],
  ['a later one opens the application', 'Garage Test', 'Nouveau véhicule', '/vehicules/nouveau'],
])('%s', async (_case, name, title, address) => {
  server.acceptToken()
  server.setGarage(name)
  await comeBack()

  expect(await findTitle(title)).toBeVisible()
  expect(requests).toMatchObject([
    { path: '/token', body: { auth_code: 'opaque-code', code_verifier: 'fictitious-verifier' } },
  ])
  expect(window.location.href).toBe(`${window.location.origin}${address}`)
})

test('the return shows that it is in progress, and never the form', async () => {
  server.answer('pending')
  await comeBack()

  await vi.waitFor(() => expect(requests).toHaveLength(1))
  expect(screen.getByRole('status')).toHaveTextContent('Chargement…')
  expect(screen.queryByRole('heading')).not.toBeInTheDocument()
})

test.each(['offline' as const, refusal(400, 'bad_code_verifier')])(
  'a code refused with %j returns to the form, without the code',
  async (answer) => {
    server.answer(answer)
    await comeBack()

    expect(await findTitle('Créer mon garage')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'La connexion avec Google a échoué. Réessayez.',
    )
    expect(window.location.href).toBe(`${window.location.origin}/inscription`)
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  },
)
