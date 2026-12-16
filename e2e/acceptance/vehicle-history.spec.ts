import { stat } from 'node:fs/promises'

import { expect, type Page } from '@playwright/test'

import { expectScreen, logInAndNameGarage } from './support/vehicle-draft.ts'
import { daysAgo, ledgerEntryCount, test } from './support/vehicles.ts'

/** The four parts of the listing, in the words of the welcome screen. */
const LISTING_PARTS = ['Titre', 'Présentation', 'Points clés', 'Contact'] as const

/** The past vehicles, newest first, with the status the list shows. */
const HISTORY = [
  ['Renault Clio V', 'Échoué'],
  ['Peugeot 208', 'Terminé'],
  ['Citroën C3', 'Échoué'],
] as const

/** A date in French: `16 décembre 2026`, `16 déc. 2026` or `16/12/2026`. */
const FRENCH_DATE =
  /\b\d{1,2}(er)? (janv\.?|janvier|févr\.?|février|mars|avr\.?|avril|mai|juin|juil\.?|juillet|août|sept\.?|septembre|oct\.?|octobre|nov\.?|novembre|déc\.?|décembre) \d{4}\b|\b\d{2}\/\d{2}\/\d{4}\b/

/** A control by its name: a button, or a link that downloads or navigates. */
function control(page: Page, name: string) {
  return page
    .getByRole('button', { name, exact: true })
    .or(page.getByRole('link', { name, exact: true }))
}

/** The rows of the vehicle list: links that open a seeded vehicle. */
function vehicleRows(page: Page) {
  return page
    .getByRole('main')
    .getByRole('link')
    .filter({ hasText: /Renault Clio V|Peugeot 208|Citroën C3/ })
}

async function openHistory(page: Page) {
  await page.getByRole('link', { name: 'Mes véhicules & profil', exact: true }).click()
  await expectScreen(page, 'Mes véhicules')
}

/** The balance card shows 0 packs, on the free trial. */
async function expectNoPackLeft(page: Page) {
  const card = page.getByRole('region', { name: 'Packs restants', exact: true })
  await expect(card).toBeVisible()
  await expect(card).toContainText(/(^|\D)0(\D|$)/)
  await expect(card).toContainText('Essai gratuit')
}

test.describe('the history of the vehicles', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer finds past vehicles, newest first, and reopens them without using a credit', async ({
    accounts,
    browser,
    page,
    vehicles,
  }) => {
    const dealer = await accounts.register()
    await vehicles.seed({
      email: dealer.email,
      title: 'Renault Clio V',
      status: 'failed',
      createdAt: daysAgo(1),
    })
    const peugeot = await vehicles.seed({
      email: dealer.email,
      title: 'Peugeot 208',
      status: 'completed',
      createdAt: daysAgo(2),
      debit: true,
    })
    await vehicles.seed({
      email: dealer.email,
      title: 'Citroën C3',
      status: 'failed',
      createdAt: daysAgo(3),
    })

    // The list, newest first.
    await logInAndNameGarage(page, dealer)
    await openHistory(page)
    await expectNoPackLeft(page)
    const rows = vehicleRows(page)
    await expect(rows).toHaveCount(HISTORY.length)
    for (const [index, [title, status]] of HISTORY.entries()) {
      const row = rows.nth(index)
      await expect(row).toContainText(title)
      await expect(row).toContainText(status)
      await expect(row).toContainText(FRENCH_DATE)
    }
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // Reopen the completed vehicle: its photos and its listing, as on the day of the generation.
    await rows.filter({ hasText: 'Peugeot 208' }).click()
    await expect(page).toHaveURL(new RegExp(`/vehicules/${peugeot.id}$`))
    const after = page.getByRole('img', { name: /^Après( |$)/ })
    await expect(after).toHaveCount(1)
    await expect
      .poll(() => after.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0)
    for (const name of LISTING_PARTS) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible()
    }

    const one = page.waitForEvent('download')
    await control(page, 'Télécharger la photo 1').click()
    const photo = await one
    expect(photo.suggestedFilename()).toMatch(/\.jpg$/)
    expect((await stat(await photo.path())).size).toBeGreaterThan(0)

    await page.getByRole('button', { name: "Copier l'annonce", exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Annonce copiée' })).toHaveCount(1)

    // No credit used: the same balance, and only the trial and the debit of the seed.
    await openHistory(page)
    await expectNoPackLeft(page)
    expect(await ledgerEntryCount(dealer.email)).toBe(2)

    // Reopen a failed vehicle: it offers a new generation, which the test does not start.
    await vehicleRows(page).filter({ hasText: 'Renault Clio V' }).click()
    await expect(control(page, 'Réessayer')).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // Another garage cannot open it.
    const intruder = await accounts.register()
    const other = await browser.newContext()
    try {
      const otherPage = await other.newPage()
      await logInAndNameGarage(otherPage, intruder)
      await otherPage.goto(`/vehicules/${peugeot.id}`)
      await expect(otherPage.getByText('Véhicule introuvable.', { exact: true })).toBeVisible()
    } finally {
      await other.close()
    }
  })
})
