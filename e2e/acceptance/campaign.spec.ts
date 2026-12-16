import { expect, type Page } from '@playwright/test'
import { Client } from 'pg'

import { test } from './support/accounts.ts'
import { takeEmailLink } from './support/mailbox.ts'
import { stack } from './support/stack.ts'

/** Fictitious values; the campaign name is unique to the run, so that its counts are its own. */
function inventCampaign() {
  return { source: 'salon', medium: 'print', campaign: `e2e-${crypto.randomUUID()}` }
}

type Campaign = ReturnType<typeof inventCampaign>

function query({ source, medium, campaign }: Campaign) {
  return `utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}`
}

async function withDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  try {
    return await run(db)
  } finally {
    await db.end()
  }
}

/** The rows of the funnel report that name this campaign, as plain objects. */
async function readReport(campaign: Campaign, since: Date): Promise<Record<string, unknown>[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ row: Record<string, unknown> }>(
      `select to_jsonb(report) as row
         from public.funnel_report($1::timestamptz, now() + interval '1 hour', interval '1 day') report`,
      [since.toISOString()],
    )
    return rows
      .map(({ row }) => row)
      .filter((row) => JSON.stringify(row).includes(campaign.campaign))
  })
}

async function readUtm(email: string): Promise<unknown> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ utm: unknown }>(
      `select profile.utm
         from public.garage_profiles profile
         join auth.users on users.id = profile.user_id
        where users.email = $1`,
      [email],
    )
    return rows[0]?.utm
  })
}

/** Every key and value that the page keeps on the device. */
async function readDeviceStorage(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const entries = (storage: Storage) =>
      Object.keys(storage).flatMap((key) => [key, storage.getItem(key) ?? ''])
    return [...entries(localStorage), ...entries(sessionStorage), document.cookie]
  })
}

async function expectNothingStored(page: Page, campaign: Campaign) {
  const stored = await readDeviceStorage(page)
  expect(stored.filter((text) => text.includes(campaign.campaign))).toEqual([])
}

test.describe('the funnel by campaign', () => {
  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a visitor from a campaign signs up, and the sign-up is counted for that campaign', async ({
    accounts,
    browser,
    page,
  }) => {
    test.setTimeout(90_000)
    // The clock of the database may differ a little from the one of the test.
    const since = new Date(Date.now() - 60_000)
    const campaign = inventCampaign()
    const account = accounts.invent()

    await page.goto(`/?${query(campaign)}`)
    await page.getByRole('link', { name: 'Commencer', exact: true }).click()
    await expect(page).toHaveURL(`/inscription?${query(campaign)}`)
    await expect(page.getByRole('heading', { name: 'Créer mon garage', exact: true })).toBeVisible()

    await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
    await page.getByLabel('Email', { exact: true }).fill(account.email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(account.password)
    await page.getByRole('button', { name: 'Créer mon compte', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Vérifiez vos emails', exact: true }),
    ).toBeVisible()

    // Emails often open in another browser than the one of the sign-up.
    const otherContext = await browser.newContext()
    const otherPage = await otherContext.newPage()
    await otherPage.goto(await takeEmailLink(account.email))
    await otherPage.getByRole('button', { name: 'Confirmer mon adresse', exact: true }).click()
    await expect(otherPage).toHaveURL('/connexion')
    await expect(otherPage.getByRole('main')).toContainText(
      'Votre adresse est confirmée. Connectez-vous.',
    )

    await expect
      .poll(() => readReport(campaign, since), { message: 'the report counts the sign-up' })
      .toHaveLength(1)
    const [row] = await readReport(campaign, since)
    expect(Number(row?.signup_completed)).toBe(1)

    const utm = await readUtm(account.email)
    expect(utm).toBeInstanceOf(Object)
    expect(Object.values(utm as object).sort()).toEqual(
      [campaign.source, campaign.medium, campaign.campaign].sort(),
    )

    await expectNothingStored(page, campaign)
    await expectNothingStored(otherPage, campaign)
    await otherContext.close()
  })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('without a campaign, "Commencer" leads to the sign-up alone', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Commencer', exact: true })).toHaveAttribute(
      'href',
      '/inscription',
    )
  })
})
