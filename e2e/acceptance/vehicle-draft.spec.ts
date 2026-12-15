import { expect, type Page } from '@playwright/test'

import { expectScreen, logInAndNameGarage, PHOTOS, test } from './support/vehicle-draft.ts'

const DETAILS = [
  ['Année', '2020'],
  ['Kilométrage', '68000'],
  ['Boîte / Carburant', 'Automatique, Diesel'],
  ['Prix', '17990'],
  ['Remarques rapides', 'Première main, carnet à jour.'],
] as const

function stepOne(page: Page) {
  return {
    counter: (count: number) => page.getByText(`${count}/4 photos`, { exact: true }),
    tiles: page.getByRole('img', { name: /^Photo \d+$/ }),
    decor: (name: string) =>
      page
        .getByRole('radiogroup', { name: 'Décor', exact: true })
        .getByRole('radio', { name, exact: true }),
    plate: page.getByRole('switch', { name: 'Masquer la plaque avec mon logo', exact: true }),
    next: page.getByRole('button', { name: 'Continuer', exact: true }),
  }
}

/** The values of step 2, as the screen shows them. */
async function readDetails(page: Page) {
  const labels = ['Marque & Modèle', ...DETAILS.map(([label]) => label)]
  return Promise.all(labels.map((label) => page.getByLabel(label, { exact: true }).inputValue()))
}

test.describe('the draft of a vehicle', () => {
  // Locked: the last ticket of the story turns `test.fixme(` into `test(`, and nothing else.
  test.fixme('a dealer adds photos, picks a decor, fills the details and reaches "Générer"', async ({
    dealer,
    page,
  }) => {
    await logInAndNameGarage(page, dealer)
    const step = stepOne(page)

    // Step 1, by default: a trial credit allows 4 photos.
    await expect(step.counter(0)).toBeVisible()
    await expect(page.getByText('1 à 4 photos du véhicule.', { exact: true })).toBeVisible()
    await expect(step.next).toBeDisabled()
    await expect(step.decor('Showroom Moderne')).toBeChecked()
    await expect(step.plate).toBeChecked()
    await expect(step.plate).toHaveAccessibleDescription('Sans logo, le nom du garage est utilisé.')

    // Add two photos, then remove one.
    const opened = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Galerie', exact: true }).click()
    await (await opened).setFiles(PHOTOS)
    await expect(step.tiles).toHaveCount(2)
    await expect(step.counter(2)).toBeVisible()
    await expect(step.next).toBeEnabled()
    await expectScreen(page, 'Nouveau véhicule')

    await page.getByRole('button', { name: 'Retirer la photo 2', exact: true }).click()
    await expect(step.counter(1)).toBeVisible()
    await expect(step.tiles).toHaveCount(1)

    // Decor and plate, then step 2 with the simulated suggestion.
    await step.decor('Studio Clair').check()
    await step.plate.uncheck()
    await expect(step.plate).not.toBeChecked()
    await step.next.click()
    await expectScreen(page, 'Détails')
    await expect(page.getByLabel('Marque & Modèle', { exact: true })).toHaveValue('Peugeot 308')
    await expect(page.getByText('Suggéré, à vérifier', { exact: true })).toBeVisible()

    for (const [label, value] of DETAILS) {
      await page.getByLabel(label, { exact: true }).fill(value)
    }
    // Leaves the last field, in case the screen formats a value on blur.
    await page.getByLabel('Remarques rapides', { exact: true }).blur()
    const details = await readDetails(page)

    // Back to step 1 by the link: nothing is lost.
    await page.getByRole('link', { name: 'Photos', exact: true }).click()
    await expectScreen(page, 'Nouveau véhicule')
    await expect(step.tiles).toHaveCount(1)
    await expect(step.counter(1)).toBeVisible()
    await expect(step.decor('Studio Clair')).toBeChecked()
    await expect(step.plate).not.toBeChecked()

    // A round trip through the tab bar: nothing is lost either.
    await page.getByRole('link', { name: 'Mes véhicules & profil', exact: true }).click()
    await expectScreen(page, 'Mes véhicules')
    await page.getByRole('link', { name: 'Nouveau véhicule', exact: true }).click()
    await expectScreen(page, 'Nouveau véhicule')
    await step.next.click()
    await expectScreen(page, 'Détails')
    expect(await readDetails(page)).toEqual(details)

    // The end of the journey: the generation itself belongs to the next story.
    const generate = page.getByRole('button', { name: 'Générer le Pack Véhicule', exact: true })
    await expect(generate).toBeVisible()
    await expect(generate).toBeEnabled()
    expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
  })
})
