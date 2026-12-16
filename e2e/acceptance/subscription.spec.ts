import { expect, type Page } from '@playwright/test'

import { PAYMENT_URL, sessionIdOf, test } from './support/payments.ts'
import {
  checkoutIdsOf,
  deliverStripeEvent,
  formatDay,
  monthFrom,
  newSubscriptionId,
  now,
  paidInvoice,
  readPlans,
  subscription,
} from './support/subscriptions.ts'
import { logInAndNameGarage } from './support/vehicle-draft.ts'
import { readBalance } from './support/vehicle-pack.ts'

const OFFERS_URL = /\/offres$/
const VEHICLES_URL = /\/vehicules$/

/** A control by its name: a button, or a link that navigates. */
function control(page: Page, name: string) {
  return page
    .getByRole('button', { name, exact: true })
    .or(page.getByRole('link', { name, exact: true }))
}

/** An offer of the offers page, by its name. */
function offer(page: Page, name: 'Starter' | 'Pro') {
  return page.getByRole('region', { name, exact: true })
}

const subscriptionCard = (page: Page) =>
  page.getByRole('region', { name: 'Abonnement', exact: true })
const balanceCard = (page: Page) =>
  page.getByRole('region', { name: 'Packs restants', exact: true })

async function expectNoHorizontalScroll(page: Page) {
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

/** Opens the list of vehicles, and waits for the balance that the server holds. */
async function openVehicles(page: Page, balance: number) {
  await page.goto('/vehicules')
  await expect(page).toHaveURL(VEHICLES_URL)
  await expect(balanceCard(page).getByText(String(balance), { exact: true })).toBeVisible()
  await expectNoHorizontalScroll(page)
}

test.describe('the subscription', () => {
  // Locked: the last ticket of the story (M4-US2-T5) turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer subscribes, sees the plan, renews, fails a payment and cancels', async ({
    dealer,
    page,
  }) => {
    // 1. No subscription yet.
    await logInAndNameGarage(page, dealer)
    const plans = await readPlans(dealer)
    const starter = plans.starter
    const initial = await readBalance(dealer.email)
    await openVehicles(page, initial)
    await expect(subscriptionCard(page)).toContainText('Aucun abonnement.')
    const seeOffers = subscriptionCard(page).getByRole('link', {
      name: 'Voir les offres',
      exact: true,
    })
    await expect(seeOffers).toHaveAttribute('href', '/offres')

    // 2. The plans are open, and nothing advertises a priority.
    await seeOffers.click()
    await expect(page).toHaveURL(OFFERS_URL)
    await expect(offer(page, 'Starter').getByRole('button')).toBeEnabled()
    await expect(offer(page, 'Pro').getByRole('button')).toBeEnabled()
    await expect(page.getByText(/priorit/i)).toHaveCount(0)
    await expectNoHorizontalScroll(page)

    // 3. Starter: the invoice, then the subscription, as Stripe may send them.
    await offer(page, 'Starter').getByRole('button').click()
    await expect(page).toHaveURL(PAYMENT_URL)
    const { customerId, sessionId } = await checkoutIdsOf(dealer.email, 'starter')
    expect(sessionId).toBe(sessionIdOf(page))
    const subscriptionId = newSubscriptionId()
    const first = monthFrom(now())
    const ids = { customerId, subscriptionId, plan: 'starter', offer: starter } as const
    const firstInvoice = paidInvoice({
      ...ids,
      billingReason: 'subscription_create',
      period: first,
    })
    const firstInvoiceEvent = `evt_${crypto.randomUUID()}`
    expect(
      await deliverStripeEvent('invoice.paid', firstInvoice, { eventId: firstInvoiceEvent }),
    ).toBe(200)
    expect(
      await deliverStripeEvent(
        'customer.subscription.created',
        subscription({ ...ids, id: subscriptionId, status: 'active', period: first }),
      ),
    ).toBe(200)
    await expect(page.getByText('Abonnement activé.', { exact: true })).toBeVisible()
    await expectNoHorizontalScroll(page)

    const subscribed = initial + starter.credits
    await expect.poll(() => readBalance(dealer.email)).toBe(subscribed)
    await openVehicles(page, subscribed)
    await expect(subscriptionCard(page)).toContainText('Formule Starter')
    await expect(subscriptionCard(page)).toContainText(`Renouvellement le ${formatDay(first.end)}`)
    await expect(page.getByText('Essai gratuit', { exact: true })).toHaveCount(0)

    // 4. The same invoice again, as the same event and as another one: granted once.
    expect(
      await deliverStripeEvent('invoice.paid', firstInvoice, { eventId: firstInvoiceEvent }),
    ).toBe(200)
    expect(await deliverStripeEvent('invoice.paid', firstInvoice)).toBe(200)
    expect(await readBalance(dealer.email)).toBe(subscribed)

    // 5. The renewal grants the credits of the plan once.
    const second = monthFrom(first.end)
    const renewal = paidInvoice({ ...ids, billingReason: 'subscription_cycle', period: second })
    expect(await deliverStripeEvent('invoice.paid', renewal)).toBe(200)
    expect(await deliverStripeEvent('invoice.paid', renewal)).toBe(200)
    const renewed = subscribed + starter.credits
    await expect.poll(() => readBalance(dealer.email)).toBe(renewed)

    // 6. A failed payment: a message, and no credit.
    expect(
      await deliverStripeEvent(
        'customer.subscription.updated',
        subscription({ ...ids, id: subscriptionId, status: 'past_due', period: second }),
      ),
    ).toBe(200)
    await openVehicles(page, renewed)
    await expect(subscriptionCard(page)).toContainText('Paiement échoué')
    expect(await readBalance(dealer.email)).toBe(renewed)

    // 7. One subscription per garage.
    await page.goto('/offres')
    for (const name of ['Starter', 'Pro'] as const) {
      await expect(offer(page, name).getByRole('button')).toBeDisabled()
      await expect(offer(page, name)).toContainText('Abonnement en cours')
    }
    await expectNoHorizontalScroll(page)

    // 8. The customer portal of the simulated provider sends the dealer back.
    await openVehicles(page, renewed)
    const portal = page.waitForResponse(
      (response) =>
        response.url().includes('/functions/v1/billing-portal') &&
        response.request().method() === 'POST',
    )
    const visited: string[] = []
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(frame.url())
    })
    await control(page, 'Gérer mon abonnement').click()
    const portalResponse = await portal
    expect(portalResponse.status()).toBe(200)
    const { url } = (await portalResponse.json()) as { url: string }
    const portalUrl = new URL(url).href
    expect(portalUrl).not.toMatch(VEHICLES_URL)
    // The browser goes to the portal address, then comes back to the list of vehicles.
    await expect.poll(() => visited).toContain(portalUrl)
    await expect
      .poll(() => visited.slice(visited.indexOf(portalUrl) + 1).some((u) => VEHICLES_URL.test(u)))
      .toBe(true)
    await expect(page).toHaveURL(VEHICLES_URL)
    await expectNoHorizontalScroll(page)

    // 9. Cancelled in the portal: it ends with the period.
    expect(
      await deliverStripeEvent(
        'customer.subscription.updated',
        subscription({
          ...ids,
          id: subscriptionId,
          status: 'active',
          period: second,
          cancelAtPeriodEnd: true,
        }),
      ),
    ).toBe(200)
    await openVehicles(page, renewed)
    await expect(subscriptionCard(page)).toContainText(`Résiliation le ${formatDay(second.end)}`)

    // 10. Ended.
    expect(
      await deliverStripeEvent(
        'customer.subscription.deleted',
        subscription({ ...ids, id: subscriptionId, status: 'canceled', period: second }),
      ),
    ).toBe(200)
    await page.goto('/vehicules')
    await expect(subscriptionCard(page)).toContainText('Aucun abonnement.')
    await expectNoHorizontalScroll(page)
  })
})
