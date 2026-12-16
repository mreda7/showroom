import { createHmac } from 'node:crypto'

import { expect, mergeTests, type Page } from '@playwright/test'

import { type Account } from './accounts.ts'
import { stack } from './stack.ts'
import { expectScreen, logInAndNameGarage, PHOTOS } from './vehicle-draft.ts'
import { test as withPackDealer, userIdOf } from './vehicle-pack.ts'
import { test as withVehicles } from './vehicles.ts'

/** The value of `STRIPE_WEBHOOK_SECRET` in `supabase/config.jsonc`: local only, public. */
const WEBHOOK_SECRET = 'local-only-stripe-webhook'

export interface DeliveryOptions {
  /** The id of the event, `evt_<uuid>` by default: a new one at each call. */
  eventId?: string
  /** The secret that signs the event. */
  secret?: string
}

/**
 * Sends a `checkout.session.completed` event for `sessionId`, signed in the format of Stripe, to
 * the webhook of the local stack, for the user of the fixture. Returns the HTTP status.
 */
export type DeliverCheckoutCompleted = (
  sessionId: string,
  options?: DeliveryOptions,
) => Promise<number>

/** The header of Stripe: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. */
function stripeSignature(body: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${signature}`
}

/**
 * Adds `packDealer` and `vehicles`, and `deliverCheckoutCompleted`, bound to `packDealer`: it plays
 * Stripe, which the simulated payment provider of the local stack does not call.
 */
export const test = mergeTests(withPackDealer, withVehicles).extend<{
  deliverCheckoutCompleted: DeliverCheckoutCompleted
}>({
  deliverCheckoutCompleted: async ({ packDealer }, use) => {
    const userId = await userIdOf(packDealer.email)
    await use(async (sessionId, { eventId, secret = WEBHOOK_SECRET } = {}) => {
      const body = JSON.stringify({
        id: eventId ?? `evt_${crypto.randomUUID()}`,
        object: 'event',
        type: 'checkout.session.completed',
        livemode: false,
        data: {
          object: {
            id: sessionId,
            object: 'checkout.session',
            mode: 'payment',
            status: 'complete',
            payment_status: 'paid',
            client_reference_id: userId,
          },
        },
      })
      const response = await fetch(`${stack.apiUrl}/functions/v1/stripe-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Stripe-Signature': stripeSignature(body, secret),
        },
        body,
      })
      await response.body?.cancel()
      return response.status
    })
  },
})

/** The values of step 2, typed as `startPack` of `vehicle-pack.ts` does. */
export const DETAILS = [
  ['Marque & Modèle', 'Peugeot 308'],
  ['Année', '2020'],
  ['Kilométrage', '68000'],
  ['Boîte / Carburant', 'Automatique, Diesel'],
  ['Prix', '17990'],
  ['Remarques rapides', 'Première main, carnet à jour.'],
] as const

/**
 * Signs in, adds the 2 test photos and fills step 2 as `startPack` does, then presses "Générer le
 * Pack Véhicule". Unlike `startPack`, it does not wait for a vehicle page.
 */
export async function fillDraftAndGenerate(page: Page, dealer: Account) {
  await logInAndNameGarage(page, dealer)

  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Galerie', exact: true }).click()
  await (await opened).setFiles(PHOTOS)
  await expect(photoTiles(page)).toHaveCount(2)
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()

  await expectScreen(page, 'Détails')
  // Without credit, `prefill-vehicle` suggests nothing: the dealer types the make and model too.
  for (const [label, value] of DETAILS) {
    await page.getByLabel(label, { exact: true }).fill(value)
  }
  await page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true }).click()
}

/** The photos of step 1. */
export function photoTiles(page: Page) {
  return page.getByRole('img', { name: /^Photo \d+$/ })
}

/** The page after Checkout: `/paiement?session_id=cs_…`. */
export const PAYMENT_URL = /\/paiement\?session_id=cs_[A-Za-z0-9_]+$/

/** The id of the Checkout session, from the `session_id` parameter of the page URL. */
export function sessionIdOf(page: Page): string {
  const sessionId = new URL(page.url()).searchParams.get('session_id')
  if (!sessionId) throw new Error('No session_id in the URL')
  return sessionId
}
