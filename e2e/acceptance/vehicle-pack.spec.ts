import { readFile } from 'node:fs/promises'

import { expect, type Page } from '@playwright/test'

import {
  downloadSize,
  GENERATION_TIMEOUT,
  readBalance,
  startPack,
  test,
  VEHICLE_URL,
  zipEntryCount,
} from './support/vehicle-pack.ts'

/** The four parts of the listing, in the words of the welcome screen. */
const LISTING_PARTS = ['Titre', 'Présentation', 'Points clés', 'Contact'] as const

/** A control by its name: a button, or a link that downloads or navigates. */
function control(page: Page, name: string) {
  return page
    .getByRole('button', { name, exact: true })
    .or(page.getByRole('link', { name, exact: true }))
}

/** The text of a part of the listing, without its heading. */
async function listingPart(page: Page, name: (typeof LISTING_PARTS)[number]) {
  const part = page.getByRole('region', { name, exact: true })
  const heading = await part.getByRole('heading', { name, exact: true }).innerText()
  return (await part.innerText()).replace(heading, '').trim()
}

test.describe('the pack of a vehicle', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a trial dealer generates a pack, closes the app, then downloads the photos and copies the listing', async ({
    context,
    packDealer,
    page,
  }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)
    await startPack(page, packDealer, 'Première main, carnet à jour.')

    // The job is accepted: the loading state, on a phone.
    await expect(page.getByText(/^Génération en cours(\.\.\.|…)$/)).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // Closing the app does not interrupt the job.
    const url = page.url()
    await page.close()
    const again = await context.newPage()
    await again.goto(url)
    await expect(again).toHaveURL(VEHICLE_URL)

    await expect(again.getByText(/^Photos disponibles jusqu['’]au/)).toBeVisible({
      timeout: GENERATION_TIMEOUT,
    })
    const after = again.getByRole('img', { name: /^Après( |$)/ })
    await expect(after).toHaveCount(2)
    for (const image of await after.all()) {
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0)
    }
    for (const name of LISTING_PARTS) {
      await expect(again.getByRole('region', { name, exact: true })).toBeVisible()
      expect(await listingPart(again, name)).not.toBe('')
    }
    expect(await again.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // Download one photo, then all of them.
    const one = again.waitForEvent('download')
    await control(again, 'Télécharger la photo 1').click()
    const photo = await one
    expect(photo.suggestedFilename()).toMatch(/\.jpg$/)
    expect(await downloadSize(photo)).toBeGreaterThan(0)

    const all = again.waitForEvent('download')
    await control(again, 'Tout télécharger').click()
    const zip = await all
    expect(zip.suggestedFilename()).toBe('showroomflash-photos.zip')
    expect(zipEntryCount(await readFile(await zip.path()))).toBe(2)

    // Copy the listing.
    await again.getByRole('button', { name: "Copier l'annonce", exact: true }).click()
    await expect(again.getByRole('status').filter({ hasText: 'Annonce copiée' })).toHaveCount(1)
    const copied = await again.evaluate(() => navigator.clipboard.readText())
    expect(copied).toContain(await listingPart(again, 'Titre'))
    expect(copied).toContain(await listingPart(again, 'Contact'))
  })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a failed generation returns the credit', async ({ packDealer, page }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)
    await startPack(page, packDealer, 'Première main. [simulate:listing-fail]')

    await expect(page.getByText('Votre crédit vous a été rendu.', { exact: true })).toBeVisible({
      timeout: GENERATION_TIMEOUT,
    })
    await expect(control(page, 'Réessayer')).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
    await expect.poll(() => readBalance(packDealer.email)).toBe(1)
  })
})
