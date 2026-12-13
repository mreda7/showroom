import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import { preview } from 'vite'

import { test as signedInTest } from './support/signed-in.ts'

/** Opens the application and waits until the service worker answers its requests. */
async function openControlled(page: Page, url = '/') {
  await page.goto(url)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (navigator.serviceWorker.controller) return
    await new Promise((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })
    })
  })
}

function cachedUrls(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const names = await caches.keys()
    const keys = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()))
    return keys.flat().map((request) => request.url)
  })
}

test('the manifest is valid and its icons load', async ({ page }) => {
  await page.goto('/')
  const client = await page.context().newCDPSession(page)
  const { errors, url } = await client.send('Page.getAppManifest')
  expect(errors).toEqual([])

  const manifest = await (await page.request.get(url)).json()
  expect(manifest).toMatchObject({
    name: 'ShowroomFlash',
    short_name: 'ShowroomFlash',
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: '#0e0f11',
    background_color: '#0e0f11',
  })
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0e0f11')

  const icons: { src: string; sizes: string; purpose?: string }[] = manifest.icons
  expect(icons.map(({ sizes, purpose }) => [sizes, purpose])).toEqual([
    ['192x192', undefined],
    ['512x512', undefined],
    ['512x512', 'maskable'],
  ])
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  for (const { src, sizes } of [...icons, { src: touchIcon ?? '', sizes: '180x180' }]) {
    const size = await page.evaluate(async (address) => {
      const image = new Image()
      image.src = address
      await image.decode()
      return `${image.naturalWidth}x${image.naturalHeight}`
    }, src)
    expect(size).toBe(sizes)
  }
})

test('the page has no inline script', async ({ page }) => {
  const html = await (await page.request.get('/')).text()
  const scripts = html.match(/<script\b[^>]*>/g) ?? []
  expect(scripts.length).toBeGreaterThan(0)
  for (const script of scripts) expect(script).toContain(' src=')
})

signedInTest('the shell opens without network, on any address', async ({ page, context }) => {
  await openControlled(page)
  await context.setOffline(true)

  await page.goto('/vehicules')
  await expect(page.getByRole('heading', { level: 1, name: 'Mes véhicules' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible()
})

test('the cache never holds a query string, another origin or an authorized call', async ({
  page,
  baseURL,
}) => {
  await openControlled(page)
  const before = await cachedUrls(page)
  expect(before.length).toBeGreaterThan(0)

  await page.goto('/?code=test-code')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.evaluate(async () => {
    await fetch('/icon.svg?authorized', { headers: { Authorization: 'Bearer test' } })
    // Same server under another name: another origin for the browser.
    const other = new URL('/icon.svg', location.href)
    other.hostname = 'other.localhost'
    await fetch(other, { mode: 'no-cors' })
  })

  const after = await cachedUrls(page)
  expect(after.toSorted()).toEqual(before.toSorted())
  for (const url of after) {
    expect(url).not.toContain('test-code')
    expect(new URL(url).origin).toBe(baseURL)
  }
})

test('a new deployment is used at the latest on the second load', async ({ page }, testInfo) => {
  const outDir = testInfo.outputPath('dist')
  await cp('dist', outDir, { recursive: true })
  const server = await preview({
    configFile: false,
    logLevel: 'error',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 },
  })
  try {
    const address = server.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('No port')
    const url = `http://127.0.0.1:${address.port}/`
    await openControlled(page, url)

    // What a build changes: the page, and its revision in the service worker.
    const html = await readFile(join(outDir, 'index.html'), 'utf8')
    await writeFile(join(outDir, 'index.html'), html.replace('<html', '<html data-version="2"'))
    const worker = await readFile(join(outDir, 'sw.js'), 'utf8')
    const nextWorker = worker.replace(
      /(url:"index\.html",revision:")[^"]+|(revision:")[^"]+(",url:"index\.html")/,
      (_match, before = '', revision = '', after = '') => `${before}${revision}version-2${after}`,
    )
    expect(nextWorker).not.toBe(worker)
    await writeFile(join(outDir, 'sw.js'), nextWorker)

    await page.reload()
    // The old page may still show on this load, while the new worker takes over.
    // Until it is active, the cache holds both versions of the page.
    await expect
      .poll(async () => (await cachedUrls(page)).filter((key) => key.includes('/index.html')))
      .toEqual([`${url}index.html?__WB_REVISION__=version-2`])
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-version', '2')
  } finally {
    await server.close()
  }
})
