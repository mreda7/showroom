import { fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { openSession, SESSION_KEY, startAuthServer } from '@/test/auth-server'
import { findTitle } from '@/test/open'

let server: ReturnType<typeof startAuthServer>

beforeEach(() => {
  server = startAuthServer()
  vi.resetModules()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** With a client that starts now, as when the browser loads the application. */
async function load(address: string) {
  const { routes } = await import('@/routes')
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [address] })} />)
}

test('the logout does not wait for the client to renew the session', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  server.answer('offline')
  openSession({ expires_at: 1 })
  await load('/vehicules')
  await findTitle('Mes véhicules')
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }))

  expect(await findTitle('Connexion')).toBeVisible()
  expect(localStorage.getItem(SESSION_KEY)).toBeNull()
})

test('a session forgotten in another tab closes this one', async () => {
  openSession()
  await load('/vehicules')
  await findTitle('Mes véhicules')

  localStorage.removeItem(SESSION_KEY)
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_KEY, newValue: null }))
  expect(await findTitle('Connexion')).toBeVisible()
})
