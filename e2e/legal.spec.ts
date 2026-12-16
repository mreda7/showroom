import { expect, test } from '@playwright/test'

const DOCUMENTS = [
  ['Conditions d’utilisation', '/conditions'],
  ['Politique de confidentialité', '/confidentialite'],
  ['Mentions légales', '/mentions-legales'],
  ['Conditions de vente', '/conditions-de-vente'],
] as const

test('the links of the welcome page open the legal documents', async ({ page }) => {
  for (const [name, address] of DOCUMENTS) {
    await page.goto('/')
    await page.getByRole('link', { name }).click()
    await expect(page).toHaveURL(address)
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    await page.getByRole('link', { name: 'Retour à l’accueil' }).click()
    await expect(page).toHaveURL('/')
  }
})

test('the documents of the sign-up keep the content of the form', async ({ context, page }) => {
  await page.goto('/inscription')
  await page.getByLabel('Nom du garage').fill('Garage Test')
  const opened = context.waitForEvent('page')
  await page.getByRole('link', { name: 'Conditions d’utilisation' }).click()
  await expect(await opened).toHaveURL('/conditions')
  await expect(page.getByLabel('Nom du garage')).toHaveValue('Garage Test')
})
