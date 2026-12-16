import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test } from 'vitest'

import { routes } from '@/routes'
import { findTitle, open } from '@/test/open'

const WELCOME = 'Du parking au showroom en 2 minutes.'
const DELETED = 'Votre compte a été supprimé.'

test('opened directly, the welcome screen says nothing about a deleted account', async () => {
  open('/')

  expect(await findTitle(WELCOME)).toBeVisible()
  expect(screen.queryByText(DELETED)).not.toBeInTheDocument()
})

test('after a deletion, the welcome screen says so in a status', async () => {
  const router = createMemoryRouter(routes, {
    initialEntries: [{ pathname: '/', state: { accountDeleted: true } }],
  })
  render(<RouterProvider router={router} />)

  expect(await findTitle(WELCOME)).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent(DELETED)
})
