import { readFile } from 'node:fs/promises'

import { expect, type Page } from '@playwright/test'

import { sendPhoto } from './support/demo.ts'
import {
  countDemoCompleted,
  countVehicles,
  deliverCheckoutCompleted,
  expectNoHorizontalScroll,
  readEvents,
  sendDemoFrom,
  test,
  watchErrors,
} from './support/launch.ts'
import { takeEmailLink } from './support/mailbox.ts'
import { DETAILS, PAYMENT_URL, photoTiles, sessionIdOf } from './support/payments.ts'
import { expectScreen, PHOTOS } from './support/vehicle-draft.ts'
import {
  downloadSize,
  GENERATION_TIMEOUT,
  readBalance,
  userIdOf,
  VEHICLE_URL,
  zipEntryCount,
} from './support/vehicle-pack.ts'

const SIGN_UP_URL = /\/inscription$/
const OFFERS_URL = /\/offres$/

/** The credits of the Discovery Pack in the simulated catalogue (`_shared/payments.ts`). */
const DISCOVERY_CREDITS = 10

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

/** On step 1 of a new vehicle: adds the 2 test photos, then goes to step 2. */
async function addPhotos(page: Page) {
  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Galerie', exact: true }).click()
  await (await opened).setFiles(PHOTOS)
  await expect(photoTiles(page)).toHaveCount(2)
  await expectNoHorizontalScroll(page)
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expectScreen(page, 'Détails')
}

test.describe('the launch journey', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a visitor tries the demo, signs up, generates the free pack, then buys the Discovery Pack, without errors', async ({
    page,
    visitor,
  }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)
    const errors = watchErrors(page)
    const demosBefore = await countDemoCompleted()

    // 1. The demo: one watermarked preview, then a refusal that invites to sign up.
    await sendDemoFrom(page, visitor.ip)
    await page.goto('/essai')
    await sendPhoto(page)
    const preview = page.getByRole('img', { name: 'Aperçu avec filigrane', exact: true })
    await expect(preview).toBeVisible({ timeout: GENERATION_TIMEOUT })
    await expect
      .poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0)
    await expectNoHorizontalScroll(page)

    await page.reload()
    await sendPhoto(page)
    await expect(
      page.getByRole('heading', { name: 'Vous avez déjà utilisé votre essai', exact: true }),
    ).toBeVisible({ timeout: GENERATION_TIMEOUT })
    await expectNoHorizontalScroll(page)
    await page.getByRole('link', { name: 'Créer mon compte', exact: true }).click()
    await expect(page).toHaveURL(SIGN_UP_URL)

    // 2. The sign-up, confirmed by email: the free credit.
    await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
    await page.getByLabel('Email', { exact: true }).fill(visitor.email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(visitor.password)
    await page.getByRole('button', { name: 'Créer mon compte', exact: true }).click()
    await expectScreen(page, 'Vérifiez vos emails')

    await page.goto(await takeEmailLink(visitor.email))
    await page.getByRole('button', { name: 'Confirmer mon adresse', exact: true }).click()
    await expect(page).toHaveURL('/connexion')
    await expectNoHorizontalScroll(page)
    await page.getByLabel('Email', { exact: true }).fill(visitor.email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(visitor.password)
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
    await expect(page).toHaveURL('/vehicules/nouveau')
    await expectScreen(page, 'Nouveau véhicule')
    const userId = await userIdOf(visitor.email)
    await expect.poll(() => readBalance(visitor.email)).toBe(1)

    // 3. The free pack, with the default options: photos, ZIP and listing.
    await addPhotos(page)
    // The simulated suggestion: waits for it, so that it does not overwrite a field later.
    await expect(page.getByLabel('Marque & Modèle', { exact: true })).toHaveValue('Peugeot 308')
    for (const [label, value] of DETAILS) {
      await page.getByLabel(label, { exact: true }).fill(value)
    }
    await page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true }).click()
    await expect(page).toHaveURL(VEHICLE_URL)
    await expectNoHorizontalScroll(page)

    await expect(page.getByText(/^Photos disponibles jusqu['’]au/)).toBeVisible({
      timeout: GENERATION_TIMEOUT,
    })
    const after = page.getByRole('img', { name: /^Après( |$)/ })
    await expect(after).toHaveCount(2)
    for (const image of await after.all()) {
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0)
    }
    for (const name of LISTING_PARTS) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible()
      expect(await listingPart(page, name)).not.toBe('')
    }
    await expectNoHorizontalScroll(page)

    const one = page.waitForEvent('download')
    await control(page, 'Télécharger la photo 1').click()
    const photo = await one
    expect(photo.suggestedFilename()).toMatch(/\.jpg$/)
    expect(await downloadSize(photo)).toBeGreaterThan(0)
    await expectNoHorizontalScroll(page)

    const all = page.waitForEvent('download')
    await control(page, 'Tout télécharger').click()
    const zip = await all
    expect(zipEntryCount(await readFile(await zip.path()))).toBe(2)
    await expectNoHorizontalScroll(page)

    await page.getByRole('button', { name: "Copier l'annonce", exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Annonce copiée' })).toHaveCount(1)
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toContain(await listingPart(page, 'Titre'))
    expect(copied).toContain(await listingPart(page, 'Contact'))
    await expectNoHorizontalScroll(page)
    await expect.poll(() => readBalance(visitor.email)).toBe(0)

    // 4. Without credit, "Générer" opens the offers; the payment grants the credits by webhook only.
    await page.goto('/vehicules/nouveau')
    await expectScreen(page, 'Nouveau véhicule')
    await addPhotos(page)
    for (const [label, value] of DETAILS) {
      await page.getByLabel(label, { exact: true }).fill(value)
    }
    await page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true }).click()
    await expect(page).toHaveURL(OFFERS_URL)
    await expectNoHorizontalScroll(page)
    expect(await countVehicles(userId)).toBe(1)

    await page.getByRole('button', { name: 'Choisir le Pack Découverte', exact: true }).click()
    await expect(page).toHaveURL(PAYMENT_URL)
    await expectScreen(page, 'Paiement en cours de validation')
    expect(await readBalance(visitor.email)).toBe(0)

    expect(await deliverCheckoutCompleted(sessionIdOf(page), userId)).toBe(200)
    await expect(
      page.getByText(`${String(DISCOVERY_CREDITS)} packs ajoutés à votre solde.`, {
        exact: true,
      }),
    ).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expect.poll(() => readBalance(visitor.email)).toBe(DISCOVERY_CREDITS)

    // 5. The funnel: each step of the user once, and the demo counted.
    const events = await readEvents(userId)
    expect(events.map(({ name }) => name).sort()).toEqual(
      ['checkout_started', 'free_pack_generated', 'pack_purchased', 'signup_completed'].sort(),
    )
    for (const { properties } of events) {
      expect(properties).not.toContain(visitor.email)
      expect(properties).not.toContain(visitor.ip)
    }
    expect(await countDemoCompleted()).toBeGreaterThanOrEqual(demosBefore + 1)

    // 6. Without errors.
    expect(errors).toEqual([])
  })
})
