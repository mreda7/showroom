import { fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { routes } from '@/routes'
import { openSession } from '@/test/auth-server'

vi.mock('@/pages/vehicles', () => ({
  VehiclesPage: () => {
    throw new Error('Technical detail')
  },
}))

beforeEach(() => {
  openSession()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a render error shows the error screen, without technical detail', async () => {
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/vehicules'] })} />)

  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Une erreur est survenue.')
  expect(document.body).not.toHaveTextContent('Technical detail')

  const button = within(document.body).getByRole('button', { name: 'Recharger' })
  button.focus()
  expect(button).toHaveFocus()
})

test('the button reloads the page', async () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { ...window.location, reload })
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/vehicules'] })} />)

  fireEvent.click(await screen.findByRole('button', { name: 'Recharger' }))
  expect(reload).toHaveBeenCalledOnce()
})
