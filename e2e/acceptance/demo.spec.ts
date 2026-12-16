import { expect, type Page } from '@playwright/test'

import { GENERATION_TIMEOUT, holdDemoRequests, sendPhoto, test } from './support/demo.ts'

const DEMO_URL = /\/essai$/
const SIGN_UP_URL = /\/inscription$/

/** The width of the phone of `playwright.config.ts`. */
const PHONE_WIDTH = 375

/** The largest side of the preview, in pixels. */
const MAX_PREVIEW_SIDE = 800

function signUpLink(page: Page) {
  return page.getByRole('link', { name: 'Créer mon compte', exact: true })
}

/** Sends the test photo, then waits for the watermarked preview. */
async function createPreview(page: Page) {
  const held = await holdDemoRequests(page)
  await sendPhoto(page)
  await expect(
    page.getByRole('status').filter({ hasText: /Création de l['’]aperçu(\.\.\.|…)/ }),
  ).toBeVisible()
  held.release()

  const preview = page.getByRole('img', { name: 'Aperçu avec filigrane', exact: true })
  await expect(preview).toBeVisible({ timeout: GENERATION_TIMEOUT })
  await expect
    .poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: GENERATION_TIMEOUT,
    })
    .toBeGreaterThan(0)
  expect(
    await preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeLessThanOrEqual(MAX_PREVIEW_SIDE)
}

test.describe('the demo with one photo', () => {
  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a visitor opens the demo from the welcome screen and gets one watermarked preview', async ({
    page,
  }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)

    await page.goto('/')
    await page.getByRole('link', { name: 'Essayer avec 1 photo', exact: true }).click()
    await expect(page).toHaveURL(DEMO_URL)
    await expect(
      page.getByRole('heading', { name: 'Essayer avec 1 photo', exact: true }),
    ).toBeVisible()
    await expect(page.getByText(/prestataires.*24 heures/s)).toBeVisible()

    await createPreview(page)
    await expect(signUpLink(page)).toHaveAttribute('href', SIGN_UP_URL)
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(PHONE_WIDTH)
  })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a second demo from the same address is refused and invites to sign up', async ({
    page,
  }) => {
    test.setTimeout(3 * GENERATION_TIMEOUT)

    await page.goto('/essai')
    await createPreview(page)

    // The same browser context, so the same address.
    await page.reload()
    await expect(page).toHaveURL(DEMO_URL)
    await sendPhoto(page)
    await expect(
      page.getByRole('heading', { name: 'Vous avez déjà utilisé votre essai', exact: true }),
    ).toBeVisible({ timeout: GENERATION_TIMEOUT })
    await expect(signUpLink(page)).toBeVisible()

    await signUpLink(page).click()
    await expect(page).toHaveURL(SIGN_UP_URL)
  })
})
