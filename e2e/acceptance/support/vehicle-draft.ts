import { expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { type Account, test as withAccounts } from './accounts.ts'
import { stack } from './stack.ts'

interface ImageFile {
  name: string
  mimeType: string
  buffer: Buffer
}

function jpeg(name: string, base64: string): ImageFile {
  return { name, mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') }
}

/** Two drawings of a car, 64 × 48 px, made for the tests: no plate, no person. */
export const PHOTOS: ImageFile[] = [
  jpeg(
    'voiture-rouge.jpg',
    '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAA' +
      'EAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKA' +
      'AAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0' +
      'AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWi' +
      'AAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQA' +
      'AAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbA' +
      'BlACAASQBuAGMALgAgADIAMAAxADb/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZG' +
      'NywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT0' +
      '9PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAwAEADASIAAhEBAxEB/8QAGgAAAwEAAwAAAAAAAAAAAAAAAAQG' +
      'BQECA//EADAQAAAEBAMDDAMAAAAAAAAAAAABAhEDBBITBRRhIjFRFRYhIzVCVGSCkaKjstHh/8QAGgEAAwADAQAAAA' +
      'AAAAAAAAAAAAEEAwUGAv/EACMRAAICAQMEAwEAAAAAAAAAAAECAAMRBCExBRIi0TJRYUH/2gAMAwEAAhEDEQA/AKYA' +
      'AC2QwAMmdxrKTa4GXrobarZ3J+A8OcXlPs/gwnUVA4Jla6DUMoYLsf0e5ugGFzi8p9n8D+GYjn7vVW7bd53d9NALfW' +
      '5wDvFZor6lLuuAP0R4AADNJYDJncayk2uBl66G2q2dyfgNYSmN9rR/T+JCfVWMiAr9y/p1KXWlXGRj1PCdmc3Nrj0U' +
      'Vtsu7MTBcL56Vu2rya3bT33Bgatsk5P9nR19gXtTgbQD+GYjkLvVXLjd5mZ9NQgF89K3bV5Nbtp77gIWU5Xmeblrde' +
      'yzgysksazc2iBl6K32q3ZifgNYSmCdrQPV+JirG00tjOhLfc57qNKU2hUGBj3I/lvEvE/BP6CM5HjzV1a4jxVpapiL' +
      'pZi3DqAYj5cwQlDldpMWIt23bVXwYU0I1pgoSpTqJJEZ6jkARAPMauyfE4nEU1qgrSlTKNJkR6iZsRbtu2qvgwpwAA' +
      'A4gzs/yOZ2k48eVtLREaKhLVMR9LMe8Pct4l4n4J/QzwBr48ROS5y28//Z',
  ),
  jpeg(
    'voiture-bleue.jpg',
    '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAA' +
      'EAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKA' +
      'AAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0' +
      'AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWi' +
      'AAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQA' +
      'AAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbA' +
      'BlACAASQBuAGMALgAgADIAMAAxADb/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZG' +
      'NywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT0' +
      '9PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAwAEADASIAAhEBAxEB/8QAGQAAAwEBAQAAAAAAAAAAAAAAAAUG' +
      'AgME/8QAMRAAAAQDBAYLAQEAAAAAAAAAAAEREwIDBAUSFGEGFiIxUaMVISQ1QlRkgrLR4vCB/8QAGQEBAQADAQAAAA' +
      'AAAAAAAAAAAAMBAgQF/8QAGxEBAAMBAQEBAAAAAAAAAAAAAQACETEDBBL/2gAMAwEAAhEDEQA/ALYAABEABDaekmAr' +
      '5tLhHG02nEVSI9yZjy64eg535FTw9E0JN9ajmyoAJfXD0HO/IaWJbHSz3Z2mrvjvKq5FwC3jepqTJ6VXBjQAACU3gE' +
      'Np6SYCvm0uEcbTacRVIj3JmHwgtJu/6n2/Ehf56VvbLSXrZrXSeW06zH182qbbcTZVUQiLf/g8o4YymdbdhvKn8Y7j' +
      '0K/nMrOV3dYBpYlsdEvdnddu+O6iLkfEKxwxlM627DeVP4xi5VMtFdHSXVmaSY+vlUuEbcXacVEIz3JkHwgtGe/6b3' +
      'fExejg+ilaWys6vKzausg9YrW83y4PoLa+fPrYps2bHenTIUvIRdaIW4ZAIinJRB7Jhia623Ff4IKSVCcMqCGI1iKE' +
      'iM8xsAFmvGEHsxNhOKVHDAaRHCZEeYm2JrrbcV/ggpwA2bdYAOTVDPn0UUqbKjuzpcKXkI+tEPeGWsVreb5cH0FYAV' +
      'ewAcn/2Q==',
  ),
]

/** Waits for a page by its heading, then checks that it fits the width of the phone. */
export async function expectScreen(page: Page, heading: string) {
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

/** The users of `register` have no garage name: the first sign-in asks for it. */
export async function logInAndNameGarage(page: Page, { email, password }: Account) {
  await page.goto('/connexion')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Nom de votre garage', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Nom du garage', { exact: true }).fill('Garage Test')
  await page.getByRole('button', { name: 'Continuer', exact: true }).click()
  await expectScreen(page, 'Nouveau véhicule')
}

const BUCKET = 'raw-uploads'

/** Removes every object under `<user_id>/<draft_id>/` of the bucket. */
async function removeRawUploads(userIds: string[]) {
  const admin = createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const bucket = admin.storage.from(BUCKET)
  const list = async (path: string) => {
    const { data, error } = await bucket.list(path, { limit: 1000 })
    if (error) throw error
    return data.map(({ name }) => `${path}/${name}`)
  }
  for (const userId of userIds) {
    const paths = []
    for (const draft of await list(userId)) paths.push(...(await list(draft)))
    if (paths.length === 0) continue
    const { error } = await bucket.remove(paths)
    if (error) throw error
  }
}

async function findUserIds(emails: string[]): Promise<string[]> {
  const db = new Client({ connectionString: stack.dbUrl })
  await db.connect()
  try {
    const { rows } = await db.query<{ id: string }>(
      'select id from auth.users where email = any($1)',
      [emails],
    )
    return rows.map(({ id }) => id)
  } finally {
    await db.end()
  }
}

/**
 * Adds `dealer`: a user of `accounts.register()`, whose raw uploads are removed after the test,
 * before `accounts` deletes the user.
 */
export const test = withAccounts.extend<{ dealer: Account }>({
  dealer: async ({ accounts }, use) => {
    const account = await accounts.register()
    await use(account)
    await removeRawUploads(await findUserIds([account.email]))
  },
})
