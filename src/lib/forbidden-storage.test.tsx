import { fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { startAuthServer } from '@/test/auth-server'

// Alone in its file: the client checks the storage once, when it loads.
afterEach(() => {
  vi.unstubAllGlobals()
})

const findTitle = (name: string) => screen.findByRole('heading', { level: 1, name })

test('without storage, a recovery still asks for a password before anything else', async () => {
  const refuse = () => {
    throw new DOMException('Forbidden', 'SecurityError')
  }
  vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
  startAuthServer().acceptToken()
  const { routes } = await import('@/routes')
  const address = '/nouveau-mot-de-passe#token_hash=opaque-hash&type=recovery'
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [address] })} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Continuer' }))

  expect(await findTitle('Nouveau mot de passe')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), {
    target: { value: 'ten characters' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
  expect(await findTitle('Nouveau véhicule')).toBeVisible()
})
