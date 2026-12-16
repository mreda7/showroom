import { expect, type Page } from '@playwright/test'

import {
  canSign,
  creditBalance,
  expirePhotos,
  findVehicle,
  ledgerEntries,
  ledgerEntryIds,
  rowsOfUser,
  runCleanup,
  storedFiles,
  vehicleExists,
} from './support/retention.ts'
import { expectScreen, logInAndNameGarage } from './support/vehicle-draft.ts'
import { daysAgo, test } from './support/vehicles.ts'

const LOGIN_REFUSED = 'Connexion refusée.'

/** A transparent 1×1 PNG: the smallest valid logo. */
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** A control by its name: a button, or a link that downloads or navigates. */
function control(page: Page, name: string) {
  return page
    .getByRole('button', { name, exact: true })
    .or(page.getByRole('link', { name, exact: true }))
}

/** The row of the vehicle list that opens the vehicle with this title. */
function vehicleRow(page: Page, title: string) {
  return page.getByRole('main').getByRole('link').filter({ hasText: title })
}

async function openHistory(page: Page) {
  await page.getByRole('link', { name: 'Mes véhicules & profil', exact: true }).click()
  await expectScreen(page, 'Mes véhicules')
}

/** The text of the title of the listing, without its heading. */
async function listingTitle(page: Page) {
  const part = page.getByRole('region', { name: 'Titre', exact: true })
  await expect(part).toBeVisible()
  const heading = await part.getByRole('heading', { name: 'Titre', exact: true }).innerText()
  return (await part.innerText()).replace(heading, '').trim()
}

/** The paths of the files of a user, as `<bucket>/<name>`. */
async function storedPaths(userId: string) {
  return (await storedFiles(userId)).map(({ bucket_id, name }) => `${bucket_id}/${name}`)
}

test.describe('the control of the data of a garage', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('the photos expire: the files are deleted, the vehicle and its listing stay', async ({
    accounts,
    page,
    vehicles,
  }) => {
    const dealer = await accounts.register()
    const title = 'Peugeot 308 GT'
    await vehicles.seed({
      email: dealer.email,
      title,
      status: 'completed',
      createdAt: daysAgo(1),
    })
    const vehicle = await findVehicle(dealer.email, title)
    const paths = [
      ...vehicle.originalPhotos.map((name) => `raw-uploads/${name}`),
      ...vehicle.generatedPhotos.map((name) => `showroom-outputs/${name}`),
    ]
    const original = vehicle.originalPhotos[0]
    const output = vehicle.generatedPhotos[0]
    if (!original || !output) throw new Error('The seed has no photo')
    expect(await storedPaths(vehicle.userId)).toEqual(expect.arrayContaining(paths))

    // Before the expiry: the date until which the photos are available.
    await logInAndNameGarage(page, dealer)
    await page.goto(`/vehicules/${vehicle.vehicleId}`)
    await expect(page.getByText(/^Photos disponibles jusqu['’]au/)).toBeVisible()

    await expirePhotos(vehicle.vehicleId)

    // The list: the expired state, without a thumbnail.
    await page.goto('/vehicules')
    await expectScreen(page, 'Mes véhicules')
    const row = vehicleRow(page, title)
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Photos expirées')
    await expect(row.locator('img')).toHaveCount(0)

    // The result: the expired state, no photo, no download, and the listing still copies.
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/vehicules/${vehicle.vehicleId}$`))
    await expect(page.getByText('Photos expirées').first()).toBeVisible()
    await expect(page.getByRole('img', { name: /^(Avant|Après)( |$)/ })).toHaveCount(0)
    await expect(control(page, 'Télécharger la photo 1')).toHaveCount(0)
    await expect(control(page, 'Tout télécharger')).toHaveCount(0)
    const listing = await listingTitle(page)
    expect(listing).not.toBe('')
    await page.getByRole('button', { name: "Copier l'annonce", exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Annonce copiée' })).toHaveCount(1)
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(listing)
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // The server refuses the files before the job deletes them.
    expect(await canSign(dealer, 'showroom-outputs', output)).toBe(false)
    expect(await canSign(dealer, 'raw-uploads', original)).toBe(false)

    // The job deletes the files, and keeps the vehicle.
    await runCleanup()
    const left = await storedPaths(vehicle.userId)
    for (const path of paths) expect(left).not.toContain(path)
    expect(await vehicleExists(vehicle.vehicleId)).toBe(true)

    await page.reload()
    await expect(page.getByText('Photos expirées').first()).toBeVisible()
    expect(await listingTitle(page)).toBe(listing)
  })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer deletes a vehicle, with its files, and keeps the others', async ({
    accounts,
    page,
    vehicles,
  }) => {
    const dealer = await accounts.register()
    const deleted = 'Renault Mégane E-Tech'
    const kept = 'Citroën C4'
    await vehicles.seed({
      email: dealer.email,
      title: deleted,
      status: 'completed',
      createdAt: daysAgo(1),
      debit: true,
    })
    await vehicles.seed({
      email: dealer.email,
      title: kept,
      status: 'completed',
      createdAt: daysAgo(2),
    })
    const a = await findVehicle(dealer.email, deleted)
    const b = await findVehicle(dealer.email, kept)
    const pathsOf = ({ originalPhotos, generatedPhotos }: typeof a) => [
      ...originalPhotos.map((name) => `raw-uploads/${name}`),
      ...generatedPhotos.map((name) => `showroom-outputs/${name}`),
    ]

    await logInAndNameGarage(page, dealer)
    const balance = await creditBalance(a.userId)
    await page.goto(`/vehicules/${a.vehicleId}`)
    await expect(page.getByRole('region', { name: 'Titre', exact: true })).toBeVisible()

    // Cancel keeps the vehicle.
    const remove = page.getByRole('button', { name: 'Supprimer le véhicule', exact: true })
    await remove.click()
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
    await expect(dialog).toContainText('Supprimer ce véhicule ?')
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
    await dialog.getByRole('button', { name: 'Annuler', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await vehicleExists(a.vehicleId)).toBe(true)

    // Delete it.
    await remove.click()
    await dialog.getByRole('button', { name: 'Supprimer', exact: true }).click()
    await expect(page).toHaveURL(/\/vehicules$/)
    await expect(page.getByText('Véhicule supprimé.', { exact: true })).toBeVisible()
    await expect(vehicleRow(page, kept)).toHaveCount(1)
    await expect(vehicleRow(page, deleted)).toHaveCount(0)
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    const left = await storedPaths(a.userId)
    for (const path of pathsOf(a)) expect(left).not.toContain(path)
    expect(left).toEqual(expect.arrayContaining(pathsOf(b)))
    expect(await creditBalance(a.userId)).toBe(balance)

    await page.goto(`/vehicules/${a.vehicleId}`)
    await expect(page.getByText('Véhicule introuvable.', { exact: true })).toBeVisible()
  })

  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer deletes the account, with its files, and the ledger keeps anonymous entries', async ({
    accounts,
    page,
    vehicles,
  }) => {
    const dealer = await accounts.register()
    await vehicles.seed({
      email: dealer.email,
      title: 'Renault Clio V',
      status: 'completed',
      createdAt: daysAgo(1),
      debit: true,
    })
    const { userId } = await findVehicle(dealer.email, 'Renault Clio V')

    // A logo, through the profile.
    await logInAndNameGarage(page, dealer)
    await openHistory(page)
    const opened = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Ajouter mon logo', exact: true }).click()
    const chooser = await opened
    await chooser.setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG })
    await expect(
      page.getByRole('button', { name: 'Remplacer mon logo', exact: true }),
    ).toBeVisible()
    await expect
      .poll(() => storedPaths(userId))
      .toEqual(expect.arrayContaining([`garage-logos/${userId}/logo`]))
    const ledger = await ledgerEntryIds(userId)
    expect(ledger.length).toBeGreaterThan(0)

    await page.getByRole('button', { name: 'Supprimer mon compte', exact: true }).click()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
    await page.getByRole('button', { name: 'Supprimer définitivement', exact: true }).click()
    await expect(page).toHaveURL('/')
    await expect(page.getByText('Votre compte a été supprimé.', { exact: true })).toBeVisible()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)

    // The same email and password are refused.
    await page.goto('/connexion')
    await page.getByLabel('Email', { exact: true }).fill(dealer.email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(dealer.password)
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
    await expect(page.getByRole('main')).toContainText(LOGIN_REFUSED)
    await expect(page).toHaveURL('/connexion')

    // No file and no row names the user; the ledger keeps its entries, without owner.
    expect(await storedFiles(userId)).toEqual([])
    expect(await rowsOfUser(userId)).toEqual({ users: 0, garageProfiles: 0, vehicles: 0 })
    expect(await ledgerEntries(ledger)).toEqual(ledger.map((id) => ({ id, user_id: null })))
  })
})
