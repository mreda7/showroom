import { expect, type Page } from '@playwright/test'

import { stack } from './acceptance/support/stack.ts'
import { test } from './support/signed-in.ts'

const BACKGROUND = 'rgb(14, 15, 17)'
const MUTED = 'rgb(154, 158, 168)'
const PRIMARY = 'rgb(199, 233, 41)'

const tabBar = (page: Page) => page.getByRole('navigation', { name: 'Navigation principale' })

test('the page, the tab bar and the buttons use the design tokens', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => requests.push(new URL(request.url()).origin))

  await page.goto('/vehicules')
  await expect(page.locator('body')).toHaveCSS('background-color', BACKGROUND)
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(243, 245, 249)')
  await expect(page.locator('body')).toHaveCSS('font-family', /^"Inter Variable"/)
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toHaveCSS('font-family', /^"Space Grotesk Variable"/)
  await expect(heading).toHaveCSS('font-weight', '700')
  await expect(tabBar(page)).toHaveCSS('background-color', BACKGROUND)
  await expect(tabBar(page).getByRole('link').first()).toHaveCSS('color', MUTED)
  await expect(tabBar(page).getByRole('link').last()).toHaveCSS('color', PRIMARY)

  const loadedFonts = await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].filter((font) => font.status === 'loaded').map((f) => f.family)
  })
  expect(loadedFonts).toEqual(expect.arrayContaining(['Inter Variable', 'Space Grotesk Variable']))

  await page.goto('/inconnu')
  const button = page.getByRole('link')
  await expect(button).toHaveCSS('background-color', PRIMARY)
  await expect(button).toHaveCSS('color', BACKGROUND)
  await expect(button).toHaveCSS('border-radius', '24px')
  expect((await button.boundingBox())?.height).toBe(56)

  const allowed = [new URL(page.url()).origin, new URL(stack.apiUrl).origin]
  expect(requests.filter((origin) => !allowed.includes(origin))).toEqual([])
})

test('the end of a tall page stays above the tab bar, safe area included', async ({ page }) => {
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } })
  await page.goto('/vehicules')
  expect((await tabBar(page).boundingBox())?.height).toBe(64 + 34)

  const logOut = page.getByRole('button', { name: 'Se déconnecter' })
  await logOut.evaluate((button) => {
    // At once, so that the page has its final height before the scroll.
    button.style.transition = 'none'
    button.style.marginTop = '2000px'
  })
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
  })

  const last = await logOut.boundingBox()
  const bar = await tabBar(page).boundingBox()
  if (!last || !bar) throw new Error('The last element or the tab bar is not rendered')
  expect(bar.y + bar.height).toBe(667)
  expect(last.y).toBeGreaterThan(0)
  expect(last.y + last.height).toBeLessThanOrEqual(bar.y)
})

test('both labels are readable at 375 px, without horizontal scroll', async ({ page }) => {
  await page.goto('/vehicules/nouveau')

  const root = page.locator('html')
  expect(await root.evaluate((html) => html.scrollWidth)).toBe(375)
  for (const name of ['Nouveau véhicule', 'Mes véhicules & profil']) {
    const tab = tabBar(page).getByRole('link', { name })
    const box = await tab.boundingBox()
    expect(box?.height).toBeGreaterThanOrEqual(44)
    expect(box?.width).toBeGreaterThanOrEqual(44)
    await expect(tab.getByText(name)).toBeInViewport({ ratio: 1 })
    const label = await tab.getByText(name).evaluate((element) => ({
      clipped: element.scrollWidth > element.clientWidth,
      lines: element.getClientRects().length,
    }))
    expect(label).toEqual({ clipped: false, lines: 1 })
  }
})

test('tabs change page without a reload, and an address can be reloaded', async ({ page }) => {
  await page.goto('/vehicules/nouveau')
  await page.evaluate(() => {
    document.documentElement.dataset.sameDocument = 'true'
  })

  await tabBar(page).getByRole('link', { name: 'Mes véhicules & profil' }).click()
  await expect(page).toHaveURL('/vehicules')
  await expect(page.locator('html')).toHaveAttribute('data-same-document', 'true')

  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Mes véhicules' })).toBeVisible()

  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau véhicule' })).toBeVisible()
})
