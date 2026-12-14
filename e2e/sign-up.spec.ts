import { expect } from '@playwright/test'

import { test } from './acceptance/support/accounts.ts'
import { takeEmailLink } from './acceptance/support/mailbox.ts'

test('a visitor signs up, then confirms the address in another browser', async ({
  accounts,
  browser,
  page,
}) => {
  const { email, password } = accounts.invent()

  await page.goto('/')
  await page.getByRole('link', { name: 'Commencer' }).click()
  await page.getByLabel('Nom du garage').fill('Garage Test')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mot de passe').fill(password)
  await page.getByRole('button', { name: 'Créer mon compte' }).click()
  await expect(page.getByRole('heading', { name: 'Vérifiez vos emails' })).toBeVisible()
  await expect(page.getByRole('main')).toContainText(email)
  expect(page.url()).not.toContain('@')

  const link = await takeEmailLink(email)
  const context = await browser.newContext()
  const other = await context.newPage()
  await other.goto(link)
  const confirm = other.getByRole('button', { name: 'Confirmer mon adresse' })
  await expect(confirm).toBeVisible()
  await expect(other).toHaveURL('/confirmation')
  await confirm.click()
  await expect(other.getByRole('main')).toContainText(
    'Votre adresse est confirmée. Connectez-vous.',
  )

  // The link only works once.
  await other.goto(link)
  await confirm.click()
  await expect(other.getByRole('heading', { name: /^Ce lien n.est plus valable$/ })).toBeVisible()
  await context.close()
})

test('the public pages fit the width of a phone', async ({ page }) => {
  for (const address of [
    '/',
    '/inscription',
    '/verifier-email',
    '/confirmation',
    '/connexion',
    '/mot-de-passe-oublie',
    '/nouveau-mot-de-passe',
  ]) {
    await page.goto(address)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
  }
})
