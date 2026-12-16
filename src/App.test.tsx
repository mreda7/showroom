import { fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeEach, expect, test } from 'vitest'

import { routes } from '@/routes'
import { openSession } from '@/test/auth-server'

beforeEach(() => {
  openSession()
})

function open(...addresses: string[]) {
  const router = createMemoryRouter(routes, { initialEntries: addresses })
  render(<RouterProvider router={router} />)
  return router
}

const findHeading = () => screen.findByRole('heading', { level: 1 })
const tab = (name: string) => screen.getByRole('link', { name })

function expectOnlyActiveTab(name: string) {
  const nav = screen.getByRole('navigation', { name: 'Navigation principale' })
  const active = nav.querySelectorAll('[aria-current="page"]')
  expect(active).toHaveLength(1)
  expect(active[0]).toBe(tab(name))
}

test.each([
  ['/vehicules/nouveau', 'Nouveau véhicule', 'Nouveau véhicule', '1 à 4 photos du véhicule.'],
  [
    '/vehicules',
    'Mes véhicules',
    'Mes véhicules & profil',
    'Les formules payantes arrivent bientôt.',
  ],
])('%s opens the page "%s"', async (address, title, activeTab, content) => {
  open(address)

  expect(await findHeading()).toHaveTextContent(title)
  expect(document.title).toBe(`${title} · ShowroomFlash`)
  expect(screen.getByText(content)).toBeVisible()
  expectOnlyActiveTab(activeTab)
})

test('a tab opens its page, and Back returns to the first tab', async () => {
  const router = open('/vehicules/nouveau')
  await findHeading()

  fireEvent.click(tab('Mes véhicules & profil'))
  expect(await screen.findByRole('heading', { level: 1, name: 'Mes véhicules' })).toBeVisible()
  expect(router.state.location.pathname).toBe('/vehicules')
  expectOnlyActiveTab('Mes véhicules & profil')

  await router.navigate(-1)
  expect(await screen.findByRole('heading', { level: 1, name: 'Nouveau véhicule' })).toBeVisible()
  expectOnlyActiveTab('Nouveau véhicule')
})

test('an unknown address shows a link to the home page', async () => {
  open('/inconnu')

  expect(await findHeading()).toHaveTextContent('Page introuvable')
  expect(screen.getByRole('link')).toHaveAttribute('href', '/')
})
