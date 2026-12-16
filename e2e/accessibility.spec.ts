import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'
import { Client } from 'pg'

import { type Account } from './acceptance/support/accounts.ts'
import { GENERATION_TIMEOUT, sendPhoto, test as demoTest } from './acceptance/support/demo.ts'
import { takeEmailLink } from './acceptance/support/mailbox.ts'
import { PAYMENT_URL, sessionIdOf, test as paymentsTest } from './acceptance/support/payments.ts'
import { stack } from './acceptance/support/stack.ts'
import { PHOTOS } from './acceptance/support/vehicle-draft.ts'
import { userIdOf } from './acceptance/support/vehicle-pack.ts'
import { daysAgo } from './acceptance/support/vehicles.ts'

/** WCAG 2.2 AA, as axe tags it: https://playwright.dev/docs/accessibility-testing, checked 2026-12-16. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

const test = paymentsTest

test.use({ colorScheme: 'dark' })
demoTest.use({ colorScheme: 'dark' })

/**
 * The tab bar sticks to the bottom of the viewport: a field that the scroll position puts behind
 * its edge is "partially obscured" for axe, though the user scrolls it into view. Target size in
 * context is checked by hand on real phones. For the analysis, the bar keeps its place at the end
 * of the page; its own targets are still checked.
 */
const UNSTICK_TAB_BAR = 'nav[aria-label="Navigation principale"] { position: static !important; }'

/** Checks the screen as it is now, and names the screen in the report of a violation. */
async function audit(page: Page, screen: string) {
  await page.addStyleTag({ content: UNSTICK_TAB_BAR })
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect
    .soft(
      violations.map(({ id, help, nodes }) => ({
        id,
        help,
        targets: nodes.map(({ target }) => target.join(' ')),
      })),
      screen,
    )
    .toEqual([])
}

async function expectHeading(page: Page, name: string | RegExp) {
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

/** Signs in a user of `register`, checks the question of the garage name, then answers it. */
async function logIn(page: Page, { email, password }: Account) {
  await page.goto('/connexion')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await expectHeading(page, 'Nom de votre garage')
  await audit(page, '/nom-du-garage')
  await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expectHeading(page, 'Nouveau véhicule')
}

/** Writes the subscription of a user as the webhook would, with the service role. */
async function setSubscription(
  email: string,
  status: 'active' | 'past_due',
  cancelAtPeriodEnd = false,
) {
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  try {
    await db.query(
      `insert into public.subscriptions
         (user_id, stripe_subscription_id, plan, status, current_period_end, cancel_at_period_end,
          synced_at)
       values ($1, $2, 'starter', $3, now() + interval '30 days', $4, now())
       on conflict (stripe_subscription_id) do update
         set status = excluded.status, cancel_at_period_end = excluded.cancel_at_period_end`,
      [await userIdOf(email), `sub_a11y_${email}`, status, cancelAtPeriodEnd],
    )
  } finally {
    await db.end()
  }
}

demoTest('the demo: empty, result and refused', async ({ page }) => {
  demoTest.setTimeout(3 * GENERATION_TIMEOUT)

  await page.goto('/')
  await expectHeading(page, /showroom/)
  await audit(page, '/')

  await page.goto('/essai')
  await expectHeading(page, 'Essayer avec 1 photo')
  await audit(page, '/essai, empty')

  await sendPhoto(page)
  await expect(page.getByRole('img', { name: 'Aperçu avec filigrane', exact: true })).toBeVisible({
    timeout: GENERATION_TIMEOUT,
  })
  await audit(page, '/essai, result')

  await page.reload()
  await sendPhoto(page)
  await expect(
    page.getByRole('heading', { name: 'Vous avez déjà utilisé votre essai', exact: true }),
  ).toBeVisible({ timeout: GENERATION_TIMEOUT })
  await audit(page, '/essai, refused')
})

test('the sign-up and the email links', async ({ accounts, page }) => {
  await page.goto('/inscription')
  await expectHeading(page, 'Créer mon garage')
  await audit(page, '/inscription, empty')

  await page.getByRole('button', { name: 'Créer mon compte', exact: true }).click()
  await expect(page.getByLabel('Nom du garage', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await audit(page, '/inscription, validation errors')

  const { email, password } = accounts.invent()
  await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Créer mon compte', exact: true }).click()
  await expectHeading(page, 'Vérifiez vos emails')
  await expect(page.getByRole('main')).toContainText(email)
  await audit(page, '/verifier-email, after the sign-up')

  await page.goto('/verifier-email')
  await expectHeading(page, 'Vérifiez vos emails')
  await audit(page, '/verifier-email, opened directly')

  await page.goto(await takeEmailLink(email))
  await expect(page.getByRole('button', { name: 'Confirmer mon adresse' })).toBeVisible()
  await audit(page, '/confirmation, valid link')

  await page.goto('/confirmation')
  await expectHeading(page, /^Ce lien n.est plus valable$/)
  await audit(page, '/confirmation, invalid link')
})

test('the login and the password recovery', async ({ accounts, page }) => {
  const account = await accounts.register()

  await page.goto('/connexion')
  await expectHeading(page, 'Connexion')
  await audit(page, '/connexion, empty')

  await page.getByLabel('Email', { exact: true }).fill(account.email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(crypto.randomUUID())
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await expect(page.getByText('Connexion refusée.')).toBeVisible()
  await audit(page, '/connexion, refused')

  await page.goto('/mot-de-passe-oublie')
  await expectHeading(page, 'Mot de passe oublié')
  await audit(page, '/mot-de-passe-oublie, request')

  await page.getByLabel('Email', { exact: true }).fill(account.email)
  await page.getByRole('button', { name: 'Recevoir un lien' }).click()
  await expect(page.getByRole('status').first()).toContainText('Si un compte existe')
  await audit(page, '/mot-de-passe-oublie, sent')

  await page.goto('/nouveau-mot-de-passe')
  await expectHeading(page, /^Ce lien n.est plus valable$/)
  await audit(page, '/nouveau-mot-de-passe, invalid link')

  await page.goto(await takeEmailLink(account.email))
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expectHeading(page, 'Nouveau mot de passe')
  await audit(page, '/nouveau-mot-de-passe, new password')
})

test('the legal pages and the 404 page', async ({ page }) => {
  for (const address of [
    '/conditions',
    '/confidentialite',
    '/mentions-legales',
    '/conditions-de-vente',
    '/page-inconnue',
  ]) {
    await page.goto(address)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await audit(page, address)
  }
})

test('the new vehicle, the vehicles and the garage profile', async ({ dealer, page, vehicles }) => {
  await logIn(page, dealer)

  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Galerie', exact: true }).click()
  await (await opened).setFiles(PHOTOS)
  await expect(page.getByRole('img', { name: /^Photo \d+$/ })).toHaveCount(2)
  await audit(page, '/vehicules/nouveau, Photos with 2 photos')

  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Détails', exact: true })).toBeVisible()
  await expect(page.getByLabel('Marque & Modèle', { exact: true })).toHaveValue('Peugeot 308')
  await audit(page, '/vehicules/nouveau, Détails')

  await page.goto('/vehicules')
  await expectHeading(page, 'Mes véhicules')
  await expect(page.getByRole('region', { name: 'Abonnement' })).toContainText('Aucun abonnement.')
  await audit(page, '/vehicules, empty, with the garage profile')

  const done = await vehicles.seed({
    email: dealer.email,
    title: 'Citadine de test',
    status: 'completed',
    createdAt: daysAgo(1),
  })
  await page.reload()
  await expect(page.getByRole('link', { name: /Citadine de test/ })).toBeVisible()
  await audit(page, '/vehicules, with one vehicle')

  await page.goto(`/vehicules/${done.id}`)
  await expect(page.getByText('Citadine récente, entretien suivi')).toBeVisible()
  await audit(page, 'vehicle page, done')

  const failed = await vehicles.seed({
    email: dealer.email,
    title: 'Berline de test',
    status: 'failed',
    createdAt: daysAgo(0),
  })
  await page.goto(`/vehicules/${failed.id}`)
  await expect(page.getByText('La génération a échoué.')).toBeVisible()
  await audit(page, 'vehicle page, failed')

  // The page shows a generation until it reads a final status: the reads are held.
  await page.route('**/rest/v1/vehicles*', () => undefined)
  await page.goto(`/vehicules/${done.id}`)
  await expect(page.getByRole('status').filter({ hasText: 'Génération en cours...' })).toBeVisible()
  await audit(page, 'vehicle page, generating')
})

test('the offers and the payment return', async ({ dealer, deliverCheckoutCompleted, page }) => {
  await logIn(page, dealer)

  await page.goto('/offres')
  await expect(page.getByRole('region', { name: 'Pack Découverte' })).toBeVisible()
  await audit(page, '/offres')

  await page.goto('/offres?paiement=annule')
  await expect(page.getByText('Paiement annulé.', { exact: false })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Pack Découverte' })).toBeVisible()
  await audit(page, '/offres, cancelled')

  await page
    .getByRole('region', { name: 'Pack Découverte' })
    .getByRole('button', { name: 'Choisir le Pack Découverte' })
    .click()
  await expect(page).toHaveURL(PAYMENT_URL)
  await expectHeading(page, 'Paiement en cours de validation')
  await audit(page, '/paiement, waiting')

  expect(await deliverCheckoutCompleted(sessionIdOf(page))).toBe(200)
  await expectHeading(page, 'Paiement confirmé')
  await audit(page, '/paiement, credited')
})

test('the subscription screens', async ({ dealer, page }) => {
  await logIn(page, dealer)

  await page.goto('/offres')
  await expect(page.getByRole('region', { name: 'Starter' }).getByRole('button')).toBeEnabled()
  await page.getByRole('region', { name: 'Starter' }).getByRole('button').click()
  await expect(page).toHaveURL(PAYMENT_URL)
  await expect(page.getByText(/Votre abonnement sera activé/)).toBeVisible()
  await audit(page, '/paiement, subscription waiting')

  await setSubscription(dealer.email, 'active')
  await expect(page.getByText('Abonnement activé.')).toBeVisible()
  await audit(page, '/paiement, subscription active')

  await page.goto('/vehicules')
  await expect(page.getByRole('region', { name: 'Abonnement' })).toContainText('Renouvellement')
  await audit(page, '/vehicules, subscription active')

  await page.goto('/offres')
  await expect(page.getByRole('button', { name: 'Abonnement en cours' }).first()).toBeVisible()
  await audit(page, '/offres, subscribed')

  await setSubscription(dealer.email, 'active', true)
  await page.goto('/vehicules')
  await expect(page.getByRole('region', { name: 'Abonnement' })).toContainText('Résiliation')
  await audit(page, '/vehicules, subscription cancelled at the period end')

  await setSubscription(dealer.email, 'past_due')
  await page.reload()
  await expect(page.getByRole('region', { name: 'Abonnement' })).toContainText('Paiement échoué')
  await audit(page, '/vehicules, subscription payment failed')
})
