import { expect, type Page } from '@playwright/test'

import { type Account, test } from './support/accounts.ts'

/** A transparent 1×1 PNG: the smallest valid logo. */
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** Waits for a page by its heading, then checks that it fits the width of the phone. */
async function expectScreen(page: Page, heading: string) {
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

/** The users of `register` have no garage name: the first sign-in asks for it. */
async function logInAndNameGarage(page: Page, { email, password }: Account) {
  await page.goto('/connexion')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Nom de votre garage', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expectScreen(page, 'Nouveau véhicule')
}

async function expectLogoLoaded(page: Page) {
  const logo = page.getByRole('img', { name: 'Logo du garage', exact: true })
  await expect(logo).toBeVisible()
  await expect
    .poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
}

test.describe('the profile of a garage', () => {
  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme(
    'a dealer completes the profile, with a logo, and finds it again after a reload',
    async ({ accounts, page }) => {
      await logInAndNameGarage(page, await accounts.register())

      await page.getByRole('link', { name: 'Mes véhicules & profil', exact: true }).click()
      await expectScreen(page, 'Mes véhicules')
      await expectScreen(page, 'Profil garage')
      const name = page.getByLabel('Nom du garage', { exact: true })
      const phone = page.getByLabel('Téléphone', { exact: true })
      await expect(name).toHaveValue('Garage Test')
      await expect(phone).toHaveValue('')
      const addLogo = page.getByRole('button', { name: 'Ajouter mon logo', exact: true })
      await expect(addLogo).toBeVisible()

      const opened = page.waitForEvent('filechooser')
      await addLogo.click()
      const chooser = await opened
      await chooser.setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG })
      await expectLogoLoaded(page)
      await expect(
        page.getByRole('button', { name: 'Remplacer mon logo', exact: true }),
      ).toBeVisible()

      await name.fill('Garage du Port')
      await phone.fill('0612345678')
      await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
      await expect(page.getByRole('main')).toContainText('Profil enregistré.')

      await page.reload()
      await expect(name).toHaveValue('Garage du Port')
      await expect(phone).toHaveValue('06 12 34 56 78')
      await expectLogoLoaded(page)
    },
  )
})
