import { expect, test } from '@playwright/test'
import { preview } from 'vite'

import vercel from '../vercel.json' with { type: 'json' }

test('both tabs and the service worker work with the headers of production', async ({ page }) => {
  const headers = Object.fromEntries(
    vercel.headers.flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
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
  try {
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('No port')

    const response = await page.goto(`http://127.0.0.1:${address.port}/vehicules/nouveau`)
    expect(response?.headers()['content-security-policy']).toContain("script-src 'self'")
    await page.evaluate(() => navigator.serviceWorker.ready)
    const tabs = page.getByRole('navigation', { name: 'Navigation principale' })
    await tabs.getByRole('link', { name: 'Mes véhicules & profil' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Mes véhicules' })).toBeVisible()
    await tabs.getByRole('link', { name: 'Nouveau véhicule' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Nouveau véhicule' })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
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
