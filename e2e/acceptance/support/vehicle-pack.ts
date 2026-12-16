import { stat } from 'node:fs/promises'

import { type Download, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { type Account } from './accounts.ts'
import { stack } from './stack.ts'
import { expectScreen, logInAndNameGarage, PHOTOS, test as withDealer } from './vehicle-draft.ts'

/** The generation runs on the server, with simulated providers: longer than a screen change. */
export const GENERATION_TIMEOUT = 60_000

/** A vehicle page: `/vehicules/<uuid>`. */
export const VEHICLE_URL =
  /\/vehicules\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const OUTPUTS_BUCKET = 'showroom-outputs'

function adminClient() {
  return createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export async function userIdOf(email: string): Promise<string> {
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  try {
    const { rows } = await db.query<{ id: string }>('select id from auth.users where email = $1', [
      email,
    ])
    if (!rows[0]) throw new Error('No user with this address')
    return rows[0].id
  } finally {
    await db.end()
  }
}

/** The balance of a user, read with the administrator client. No row means 0. */
export async function readBalance(email: string): Promise<number> {
  const userId = await userIdOf(email)
  const { data, error } = await adminClient()
    .from('credit_balances')
    .select('balance')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data?.balance ?? 0
}

/** Removes every object under `<user_id>/` of the outputs bucket, at any depth. */
async function removeOutputs(userId: string) {
  const bucket = adminClient().storage.from(OUTPUTS_BUCKET)
  const files: string[] = []
  const walk = async (path: string) => {
    const { data, error } = await bucket.list(path, { limit: 1000 })
    if (error) throw error
    for (const entry of data) {
      // A folder has no id in the listing of Storage.
      if (entry.id === null) await walk(`${path}/${entry.name}`)
      else files.push(`${path}/${entry.name}`)
    }
  }
  await walk(userId)
  if (files.length === 0) return
  const { error } = await bucket.remove(files)
  if (error) throw error
}

/**
 * Adds to `dealer` the removal of the generated photos after the test, before `accounts` deletes
 * the user.
 */
export const test = withDealer.extend<{ packDealer: Account }>({
  packDealer: async ({ dealer }, use) => {
    await use(dealer)
    await removeOutputs(await userIdOf(dealer.email))
  },
})

const DETAILS = [
  ['Année', '2020'],
  ['Kilométrage', '68000'],
  ['Boîte / Carburant', 'Automatique, Diesel'],
  ['Prix', '17990'],
] as const

/**
 * Signs in, adds the 2 test photos with the default decor and masking, fills step 2 with `notes`
 * and starts the generation. Ends on the vehicle page.
 */
export async function startPack(page: Page, dealer: Account, notes: string) {
  await logInAndNameGarage(page, dealer)

  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Galerie', exact: true }).click()
  await (await opened).setFiles(PHOTOS)
  await expect(page.getByRole('img', { name: /^Photo \d+$/ })).toHaveCount(2)
  await expect(
    page
      .getByRole('radiogroup', { name: 'Décor', exact: true })
      .getByRole('radio', { name: 'Showroom Moderne', exact: true }),
  ).toBeChecked()
  await expect(
    page.getByRole('switch', { name: 'Masquer la plaque avec mon logo', exact: true }),
  ).toBeChecked()
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()

  await expectScreen(page, 'Détails')
  // The simulated suggestion: waits for it, so that it does not overwrite a field later.
  await expect(page.getByLabel('Marque & Modèle', { exact: true })).toHaveValue('Peugeot 308')
  for (const [label, value] of DETAILS) {
    await page.getByLabel(label, { exact: true }).fill(value)
  }
  await page.getByLabel('Remarques rapides', { exact: true }).fill(notes)
  await page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true }).click()

  await expect(page).toHaveURL(VEHICLE_URL)
}

/** The size of a finished download, in bytes. */
export async function downloadSize(download: Download): Promise<number> {
  return (await stat(await download.path())).size
}

/** The number of entries of a ZIP file, read from its end of central directory record. */
export function zipEntryCount(zip: Buffer): number {
  const signature = 0x06054b50
  // The record is 22 bytes, followed by a comment of at most 65535 bytes.
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === signature) return zip.readUInt16LE(at + 10)
  }
  throw new Error('Not a ZIP file')
}
