import { expect, type Page } from '@playwright/test'

import { type Account, test as base } from '../acceptance/support/accounts.ts'

/** `origin` when the application is not at the usual address. */
export async function logIn(page: Page, { email, password }: Account, origin = '') {
  await page.goto(`${origin}/connexion`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mot de passe').fill(password)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await nameGarage(page)
}

/** The users of `register` have no garage name, as after a first sign-in with Google. */
export async function nameGarage(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Nom de votre garage' })).toBeVisible()
  await page.getByLabel('Nom du garage').fill('Garage Test')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau véhicule' })).toBeVisible()
}

/** The same tests, with a page whose user is already signed in. */
export const test = base.extend({
  page: async ({ accounts, page }, use) => {
    await logIn(page, await accounts.register())
    await use(page)
  },
})
