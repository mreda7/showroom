import { expect } from '@playwright/test'
import { preview } from 'vite'

import vercel from '../vercel.json' with { type: 'json' }
import { stack } from './acceptance/support/stack.ts'
import { PHOTOS, test } from './acceptance/support/vehicle-draft.ts'
import { logIn } from './support/signed-in.ts'

test('both tabs and the service worker work with the headers of production', async ({
  dealer,
  page,
}) => {
  const headers: Record<string, string> = Object.fromEntries(
    vercel.headers.flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
  )
  // The tests use the local stack, which the deployed policy does not know.
  headers['Content-Security-Policy'] = String(headers['Content-Security-Policy']).replace(
    "connect-src 'self'",
    `connect-src 'self' ${new URL(stack.apiUrl).origin}`,
  )
  const server = await preview({
    configFile: false,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, headers },
  })
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  await page.addInitScript(() => {
    const violations: string[] = []
    Object.assign(window, { violations })
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.effectiveDirective} ${event.blockedURI}`)
    })
  })
  try {
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('No port')

    const origin = `http://127.0.0.1:${address.port}`
    await logIn(page, dealer, origin)
    const response = await page.goto(`${origin}/vehicules/nouveau`)
    expect(response?.headers()['content-security-policy']).toContain("script-src 'self'")
    await page.evaluate(() => navigator.serviceWorker.ready)
    const tabs = page.getByRole('navigation', { name: 'Navigation principale' })
    await tabs.getByRole('link', { name: 'Mes véhicules & profil' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Mes véhicules' })).toBeVisible()
    await tabs.getByRole('link', { name: 'Nouveau véhicule' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Nouveau véhicule' })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    // A photo is prepared in the browser, sent, then shown from a `blob:` address.
    const opened = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Galerie', exact: true }).click()
    await (await opened).setFiles(PHOTOS.slice(0, 1))
    const photo = page.getByRole('img', { name: 'Photo 1', exact: true })
    await expect(photo).toBeVisible()
    expect(await photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    expect(
      await page.evaluate(() => (window as unknown as { violations: string[] }).violations),
    ).toEqual([])
    expect(problems).toEqual([])

    // The policy is enforced, not only reported.
    const blocked = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (event) => {
            resolve(`${event.disposition} ${event.effectiveDirective}`)
          })
          fetch('https://attacker.example/').catch(() => undefined)
        }),
    )
    expect(blocked).toBe('enforce connect-src')
  } finally {
    await server.close()
  }
})
