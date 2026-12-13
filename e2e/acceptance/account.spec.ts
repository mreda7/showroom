import { expect, type Page } from '@playwright/test'

import { type Account, test } from './support/accounts.ts'
import { takeEmailLink } from './support/mailbox.ts'

// Both apostrophes are accepted in French texts: the typography is not under test.
const RECOVERY_SENT = /Si un compte existe avec cette adresse, un email vient d['’]être envoyé\./
const LOGIN_REFUSED = 'Connexion refusée.'

/** Waits for a page by its heading, then checks that it fits the width of the phone. */
async function expectScreen(page: Page, heading: string) {
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

async function signUp(page: Page, { email, password }: Account) {
  await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Créer mon compte', exact: true }).click()
}

async function logIn(page: Page, { email, password }: Account) {
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
}

async function expectLoggedIn(page: Page) {
  await expect(page).toHaveURL('/vehicules/nouveau')
  await expectScreen(page, 'Nouveau véhicule')
}

async function logOut(page: Page) {
  await page.getByRole('link', { name: 'Mes véhicules & profil', exact: true }).click()
  await expectScreen(page, 'Mes véhicules')
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect(page).toHaveURL('/connexion')
  await expectScreen(page, 'Connexion')
}

async function askForRecovery(page: Page, { email }: Account) {
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByRole('button', { name: 'Recevoir un lien', exact: true }).click()
  await expect(page.getByRole('main')).toContainText(RECOVERY_SENT)
}

/** What a visitor can read, without the address typed nor the seconds of a countdown. */
async function readAnswer(page: Page, { email }: Account) {
  const hide = (text: string) => text.replaceAll(email, '{email}').replace(/\d+/g, '{number}')
  return {
    path: new URL(page.url()).pathname,
    headings: (await page.getByRole('heading').allInnerTexts()).map(hide),
    text: hide(await page.locator('body').innerText()),
  }
}

test.describe.skip('the account of a garage', () => {
  test('a dealer signs up, confirms the address, logs out, and recovers the password', async ({
    accounts,
    browser,
    page,
  }) => {
    test.setTimeout(90_000)
    const account = accounts.invent()

    await page.goto('/')
    await page.getByRole('link', { name: 'Commencer', exact: true }).click()
    await expectScreen(page, 'Créer mon garage')
    await signUp(page, account)
    await expectScreen(page, 'Vérifiez vos emails')

    // Emails often open in another browser than the one of the sign-up.
    const otherContext = await browser.newContext()
    const otherPage = await otherContext.newPage()
    await otherPage.goto(await takeEmailLink(account.email))
    await expectScreen(otherPage, 'Confirmez votre adresse')
    await otherPage.getByRole('button', { name: 'Confirmer mon adresse', exact: true }).click()
    await expect(otherPage).toHaveURL('/connexion')
    await expect(otherPage.getByRole('main')).toContainText(
      'Votre adresse est confirmée. Connectez-vous.',
    )
    await expectScreen(otherPage, 'Connexion')
    await otherContext.close()

    await page.goto('/connexion')
    await logIn(page, account)
    await expectLoggedIn(page)

    await logOut(page)
    await page.goto('/vehicules')
    await expect(page).toHaveURL('/connexion')

    await page.getByRole('link', { name: 'Mot de passe oublié ?', exact: true }).click()
    await expectScreen(page, 'Mot de passe oublié')
    await askForRecovery(page, account)
    await expectScreen(page, 'Mot de passe oublié')

    await page.goto(await takeEmailLink(account.email))
    const continueButton = page.getByRole('button', { name: 'Continuer', exact: true })
    await expect(continueButton).toBeVisible()
    await continueButton.click()
    await expectScreen(page, 'Nouveau mot de passe')
    const changed = { ...account, password: crypto.randomUUID() }
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(changed.password)
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
    await expectLoggedIn(page)

    await logOut(page)
    await logIn(page, account)
    await expect(page.getByRole('main')).toContainText(LOGIN_REFUSED)
    await expect(page).toHaveURL('/connexion')
    await logIn(page, changed)
    await expectLoggedIn(page)
  })

  test('a disposable address is refused', async ({ accounts, page }) => {
    await page.goto('/inscription')
    await signUp(page, accounts.invent('mailinator.com'))
    await expect(page.getByRole('main')).toContainText(
      /Cette adresse email n['’]est pas acceptée\. Utilisez une adresse email permanente\./,
    )
  })

  test('no answer tells whether an account exists', async ({ accounts, page }) => {
    const flows = {
      signUp: async (account: Account) => {
        await page.goto('/inscription')
        await signUp(page, account)
        await expectScreen(page, 'Vérifiez vos emails')
      },
      logIn: async (account: Account) => {
        await page.goto('/connexion')
        await logIn(page, account)
        await expect(page.getByRole('main')).toContainText(LOGIN_REFUSED)
        // Its name changes while the request runs.
        await expect(page.getByRole('button', { name: 'Se connecter', exact: true })).toBeVisible()
      },
      recover: async (account: Account) => {
        await page.goto('/mot-de-passe-oublie')
        await askForRecovery(page, account)
      },
    }
    const known = { ...(await accounts.register()), password: crypto.randomUUID() }

    for (const [name, run] of Object.entries(flows)) {
      await run(known)
      const answer = await readAnswer(page, known)
      // A new one each time: signing up makes the address known.
      const unknown = accounts.invent()
      await run(unknown)
      await expect.poll(() => readAnswer(page, unknown), { message: name }).toEqual(answer)
    }
  })

  test('the legal documents open from the sign-up, without an account', async ({
    context,
    page,
  }) => {
    await page.goto('/inscription')
    for (const name of [
      "Conditions d'utilisation",
      'Politique de confidentialité',
      'Mentions légales',
    ]) {
      const title = name.replace("'", "['’]")
      const opened = context.waitForEvent('page')
      // The name of the link may also say that it opens a new tab.
      await page.getByRole('link', { name: new RegExp(title) }).click()
      const document = await opened
      await expect(
        document.getByRole('heading', { level: 1, name: new RegExp(`^${title}$`) }),
      ).toBeVisible()
      await document.close()
    }
  })
})
