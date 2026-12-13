import { fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { routes } from '@/routes'

vi.mock('@/pages/vehicles', () => ({
  VehiclesPage: () => {
    throw new Error('Technical detail')
  },
}))

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a render error shows the error screen, without technical detail', () => {
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/vehicules'] })} />)

  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('Une erreur est survenue.')
  expect(document.body).not.toHaveTextContent('Technical detail')

  const button = within(document.body).getByRole('button', { name: 'Recharger' })
  button.focus()
  expect(button).toHaveFocus()
})

test('the button reloads the page', () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { ...window.location, reload })
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/vehicules'] })} />)

  fireEvent.click(screen.getByRole('button', { name: 'Recharger' }))
  expect(reload).toHaveBeenCalledOnce()
})
