import { screen } from '@testing-library/react'
import { beforeEach, expect, test } from 'vitest'

import { openSession, startAuthServer, VEHICLE_ID, vehicleList } from '@/test/auth-server'
import { findTitle, open } from '@/test/open'

const NEW = 'Nouveau véhicule'
const MINE = 'Mes véhicules & profil'

beforeEach(() => {
  const server = startAuthServer()
  server.answerVehicle(vehicleList())
  openSession()
})

const tab = (name: string) =>
  screen
    .getByRole('navigation', { name: 'Navigation principale' })
    .querySelector(`a[href="${name === NEW ? '/vehicules/nouveau' : '/vehicules'}"]`)

test.each([
  ['/vehicules/nouveau', 'Nouveau véhicule', NEW],
  ['/vehicules', 'Mes véhicules', MINE],
  [`/vehicules/${VEHICLE_ID}`, 'Résultat', MINE],
])('on %s, only the tab "%s" is current', async (address, title, current) => {
  open(address)
  await findTitle(title)

  for (const name of [NEW, MINE]) {
    const link = tab(name)
    expect(link).toHaveAccessibleName(name)
    if (name === current) expect(link).toHaveAttribute('aria-current', 'page')
    else expect(link).not.toHaveAttribute('aria-current')
  }
})
