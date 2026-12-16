import { expect, type Page } from '@playwright/test'

import {
  DETAILS,
  fillDraftAndGenerate,
  PAYMENT_URL,
  photoTiles,
  sessionIdOf,
  test,
} from './support/payments.ts'
import { expectScreen, logInAndNameGarage } from './support/vehicle-draft.ts'
import { GENERATION_TIMEOUT, readBalance, VEHICLE_URL } from './support/vehicle-pack.ts'
import { daysAgo } from './support/vehicles.ts'

const OFFERS_URL = /\/offres$/

/** An amount in euros, as French shows it: `12,34 €`. Fictitious: the simulated catalogue. */
const AMOUNT = String.raw`\d+,\d{2}\s€`

/** A control by its name: a button, or a link that navigates. */
function control(page: Page, name: string) {
  return page
    .getByRole('button', { name, exact: true })
    .or(page.getByRole('link', { name, exact: true }))
}

/** An offer of the offers page, by its name. */
function offer(page: Page, name: 'Pack Découverte' | 'Starter' | 'Pro') {
  return page.getByRole('region', { name, exact: true })
}

/** The offer shows its price excluding and including VAT. */
async function expectPrices(page: Page, name: 'Pack Découverte' | 'Starter' | 'Pro') {
  const card = offer(page, name)
  await expect(card).toBeVisible()
  await expect(card).toContainText(new RegExp(`${AMOUNT}\\s*HT`))
  await expect(card).toContainText(new RegExp(`${AMOUNT}\\s*TTC`))
}

async function expectNoHorizontalScroll(page: Page) {
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

test.describe('the Discovery Pack', () => {
  // Locked: the last ticket of the story (M4-US1-T7) turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer without credit buys the Discovery Pack and generates the vehicle of the draft', async ({
    deliverCheckoutCompleted,
    packDealer,
    page,
    vehicles,
  }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)
    // The trial credit is used by a past vehicle.
    await vehicles.seed({
      email: packDealer.email,
      title: 'Renault Clio V',
      status: 'completed',
      createdAt: daysAgo(1),
      debit: true,
    })
    expect(await readBalance(packDealer.email)).toBe(0)

    // "Générer" without credit opens the offers.
    await fillDraftAndGenerate(page, packDealer)
    await expect(page).toHaveURL(OFFERS_URL)
    for (const name of ['Pack Découverte', 'Starter', 'Pro'] as const) {
      await expectPrices(page, name)
    }
    await expect(offer(page, 'Starter').getByRole('button')).toBeDisabled()
    await expect(offer(page, 'Pro').getByRole('button')).toBeDisabled()
    await expectNoHorizontalScroll(page)

    // The return from Checkout, before the webhook: nothing is granted.
    await page.getByRole('button', { name: 'Choisir le Pack Découverte', exact: true }).click()
    await expect(page).toHaveURL(PAYMENT_URL)
    await expectScreen(page, 'Paiement en cours de validation')
    expect(await readBalance(packDealer.email)).toBe(0)

    // The same event twice, then another event for the same session: granted once.
    const sessionId = sessionIdOf(page)
    const eventId = `evt_${crypto.randomUUID()}`
    expect(await deliverCheckoutCompleted(sessionId, { eventId })).toBe(200)
    expect(await deliverCheckoutCompleted(sessionId, { eventId })).toBe(200)
    expect(await deliverCheckoutCompleted(sessionId)).toBe(200)
    await expect(page.getByText('10 packs ajoutés à votre solde.', { exact: true })).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expect.poll(() => readBalance(packDealer.email)).toBe(10)

    // The draft is still there: its details, then its photos.
    await control(page, 'Reprendre mon véhicule').click()
    await expectScreen(page, 'Détails')
    for (const [label, value] of DETAILS) {
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(value)
    }
    await page.getByRole('link', { name: 'Photos', exact: true }).click()
    await expectScreen(page, 'Nouveau véhicule')
    await expect(photoTiles(page)).toHaveCount(2)
    await page.getByRole('button', { name: 'Continuer', exact: true }).click()
    await expectScreen(page, 'Détails')

    // A purchased credit generates the pack.
    await page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true }).click()
    await expect(page).toHaveURL(VEHICLE_URL)
    await expect.poll(() => readBalance(packDealer.email)).toBe(9)
    // Waits for the end of the job, so that the fixture removes all its photos.
    await expect(page.getByText(/^Photos disponibles jusqu['’]au/)).toBeVisible({
      timeout: GENERATION_TIMEOUT,
    })
    await expectNoHorizontalScroll(page)

    // A garage buys the Discovery Pack once: only the subscriptions are left.
    await page.goto('/offres')
    await expect(offer(page, 'Starter')).toBeVisible()
    await expect(offer(page, 'Pro')).toBeVisible()
    await expect(offer(page, 'Pack Découverte')).toHaveCount(0)
    await expect(page.getByText('Pack Découverte', { exact: true })).toHaveCount(0)
    await expectNoHorizontalScroll(page)
  })

  // Locked: the last ticket of the story (M4-US1-T7) turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a webhook with a wrong signature grants nothing', async ({
    deliverCheckoutCompleted,
    packDealer,
    page,
    vehicles,
  }) => {
    await vehicles.seed({
      email: packDealer.email,
      title: 'Renault Clio V',
      status: 'completed',
      createdAt: daysAgo(1),
      debit: true,
    })

    // An open session.
    await logInAndNameGarage(page, packDealer)
    await page.goto('/offres')
    await page.getByRole('button', { name: 'Choisir le Pack Découverte', exact: true }).click()
    await expect(page).toHaveURL(PAYMENT_URL)
    await expectNoHorizontalScroll(page)

    expect(
      await deliverCheckoutCompleted(sessionIdOf(page), { secret: 'not-the-webhook-secret' }),
    ).toBe(400)
    expect(await readBalance(packDealer.email)).toBe(0)
  })
})
