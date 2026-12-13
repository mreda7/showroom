import { expect } from '@playwright/test'

import { test } from './acceptance/support/accounts.ts'
import { takeEmailLink } from './acceptance/support/mailbox.ts'
import { logIn } from './support/signed-in.ts'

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
  await expect(page).toHaveURL('/vehicules/nouveau')
  await expect(otherTab).toHaveURL('/vehicules/nouveau')
})
