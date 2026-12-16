import { expect } from '@playwright/test'

import { test } from './acceptance/support/accounts.ts'
import { takeEmailLink } from './acceptance/support/mailbox.ts'
import { logIn, nameGarage } from './support/signed-in.ts'

test('a logout reaches the other tabs, and Back does not reopen the page', async ({
  accounts,
  context,
  page,
}) => {
  await logIn(page, await accounts.register())
  const otherTab = await context.newPage()
  await otherTab.goto('/vehicules/nouveau')
  await expect(otherTab.getByRole('heading', { name: 'Nouveau véhicule' })).toBeVisible()

  await page.getByRole('link', { name: 'Mes véhicules & profil' }).click()
  // The session of this device closes even without network.
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(page).toHaveURL('/connexion')
  await expect(otherTab).toHaveURL('/connexion')

  await context.setOffline(false)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible()
  await expect(page).toHaveURL('/connexion')
})

test('a recovery only ends with a new password', async ({ accounts, context, page }) => {
  const account = await accounts.register()
  const form = page.getByRole('heading', { name: 'Nouveau mot de passe', exact: true })

  await page.goto('/connexion')
  await page.getByRole('link', { name: 'Mot de passe oublié ?' }).click()
  // The address changes before the new screen replaces the login form, which has an Email field too.
  await expect(
    page.getByRole('heading', { name: 'Mot de passe oublié', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Email').fill(account.email)
  await page.getByRole('button', { name: 'Recevoir un lien' }).click()
  await expect(page.getByRole('status').first()).toContainText('Si un compte existe')

  await page.goto(await takeEmailLink(account.email))
  await expect(page).toHaveURL('/nouveau-mot-de-passe')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await expect(form).toBeVisible()
  await page.goto('/vehicules')
  await expect(form).toBeVisible()
  await expect(page).toHaveURL('/nouveau-mot-de-passe')
  const otherTab = await context.newPage()
  await otherTab.goto('/')
  await expect(
    otherTab.getByRole('heading', { name: 'Nouveau mot de passe', exact: true }),
  ).toBeVisible()

  await page.getByLabel('Nouveau mot de passe').fill(crypto.randomUUID())
  await page.getByRole('button', { name: 'Enregistrer' }).click()
  await expect(page).toHaveURL('/nom-du-garage')
  await expect(otherTab).toHaveURL('/nom-du-garage')
})

test('a first login asks for the garage name until it is saved', async ({ accounts, page }) => {
  const { email, password } = await accounts.register()
  const question = page.getByRole('heading', { level: 1, name: 'Nom de votre garage' })

  await page.goto('/connexion')
  // The local project has no Google keys.
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continuer avec Google' })).toBeHidden()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mot de passe').fill(password)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expect(question).toBeVisible()
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
  await page.goto('/vehicules')
  await expect(question).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL('/nom-du-garage')

  await nameGarage(page)
  await expect(page).toHaveURL('/vehicules/nouveau')
  await page.goto('/nom-du-garage')
  await expect(page).toHaveURL('/vehicules/nouveau')
})
