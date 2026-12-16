import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { routes } from '@/routes'
import { openSession, SESSION_KEY, signOuts, startAuthServer } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The routes that a visitor may open. Any other one needs a session. */
const PUBLIC = [
  '/',
  '/inscription',
  '/essai',
  '/verifier-email',
  '/confirmation',
  '/connexion',
  '/mot-de-passe-oublie',
  '/nouveau-mot-de-passe',
  '/conditions',
  '/confidentialite',
  '/mentions-legales',
  '/conditions-de-vente',
  '*',
]

const listPaths = (list: RouteObject[]): string[] =>
  list.flatMap(({ path, children = [] }) => [...(path ? [path] : []), ...listPaths(children)])
const isProtected = (path: string) => !PUBLIC.includes(path)

test.each(listPaths(routes).filter(isProtected))(
  'a visitor on %s lands on the login page, and never sees the tabs',
  async (address) => {
    const drawn: string[] = []
    const observer = new MutationObserver(() => drawn.push(document.body.innerHTML))
    observer.observe(document.body, { childList: true, subtree: true })
    const router = open(address)
    drawn.push(document.body.innerHTML)

    expect(await findTitle('Connexion')).toBeVisible()
    expect(router.state.location.pathname).toBe('/connexion')
    observer.disconnect()
    expect(drawn.join('\n')).not.toContain('Navigation principale')
  },
)

test('a new route is protected by default', async () => {
  const [root] = routes
  if (!root?.children) throw new Error('No root route')
  const added = { path: '/nouvelle-page', element: <p>Contenu protégé</p> }
  const extended = [{ ...root, children: [added, ...root.children] }] as RouteObject[]
  render(<RouterProvider router={createMemoryRouter(extended, { initialEntries: [added.path] })} />)

  expect(screen.queryByText('Contenu protégé')).not.toBeInTheDocument()
  expect(await findTitle('Connexion')).toBeVisible()
})

test('a valid session opens the application without network', async () => {
  server.answer('offline')
  openSession()
  open('/vehicules')

  expect(await findTitle('Mes véhicules')).toBeVisible()
})

test('a session to renew also opens the application without network, and stays', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  server.answer('offline')
  openSession({ expires_at: 1, refresh_token: 'offline-refresh' })
  open('/vehicules')

  expect(await findTitle('Mes véhicules')).toBeVisible()
  // The client gives up on the renewal.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await findTitle('Mes véhicules')).toBeVisible()
  expect(localStorage.getItem(SESSION_KEY)).not.toBeNull()
})

test.each(['online', 'offline'])('"Se déconnecter" signs this device out, %s', async (network) => {
  server.acceptToken()
  openSession()
  const router = open('/vehicules/nouveau')
  await findTitle('Nouveau véhicule')
  fireEvent.click(screen.getByRole('link', { name: 'Mes véhicules & profil' }))
  await findTitle('Mes véhicules')
  if (network === 'offline') server.answer('offline')
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  expect(signOuts).toEqual(network === 'online' ? ['local'] : [])

  const visited: string[] = []
  router.subscribe(({ location }) => visited.push(location.pathname))
  await act(() => router.navigate(-1))
  await vi.waitFor(() => expect(visited).toEqual(['/vehicules/nouveau', '/connexion']))
  expect(await findTitle('Connexion')).toBeVisible()

  cleanup()
  open('/vehicules')
  expect(await findTitle('Connexion')).toBeVisible()
})

test('without network, a session to renew signs out at once', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  server.answer('offline')
  openSession({ expires_at: 1, refresh_token: 'other-refresh' })
  open('/vehicules')
  await findTitle('Mes véhicules')
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})
