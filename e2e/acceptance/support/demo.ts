import { randomInt } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { test as base, expect, type Page } from '@playwright/test'

export { GENERATION_TIMEOUT } from './vehicle-pack.ts'

/** A drawing of a car, 640 × 480 px, made for the tests: no plate, no person, no metadata. */
export const DEMO_PHOTO = fileURLToPath(new URL('demo-car.jpg', import.meta.url))

/** Read by `demo-preview` only on the local stack (`DEMO_TRUST_TEST_IP` in `supabase/config.jsonc`). */
const TEST_IP_HEADER = 'X-Demo-Test-Ip'

/** A private address, new for each test: the demo of an earlier run does not block it. */
function randomTestIp(): string {
  return `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`
}

/** Gives the browser context of each test its own client address, sent with every request. */
export const test = base.extend<{ visitorIp: string }>({
  visitorIp: [
    async ({ context }, use) => {
      const ip = randomTestIp()
      await context.setExtraHTTPHeaders({ [TEST_IP_HEADER]: ip })
      await use(ip)
    },
    { auto: true },
  ],
})

/** The request to the demo function, from the browser. */
const DEMO_REQUEST = '**/functions/v1/demo-preview'

/**
 * Holds the demo requests until `release` is called, so that the loading state can be seen even when the
 * simulated providers answer at once. The requests are then sent unchanged.
 */
export async function holdDemoRequests(page: Page): Promise<{ release: () => void }> {
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(DEMO_REQUEST, async (route) => {
    await released
    await route.continue()
  })
  return { release }
}

/** On `/essai`: sets the test photo, checks the decor "Studio Clair" and sends them. */
export async function sendPhoto(page: Page) {
  await page.getByLabel('Choisir une photo', { exact: true }).setInputFiles(DEMO_PHOTO)
  const decor = page.getByRole('radio', { name: 'Studio Clair', exact: true })
  await decor.check()
  await expect(decor).toBeChecked()
  await page.getByRole('button', { name: /^Créer l['’]aperçu$/ }).click()
}
