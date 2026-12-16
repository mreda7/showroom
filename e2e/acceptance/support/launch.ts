import { createHmac, randomInt } from 'node:crypto'

import { expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import { type Account, test as withAccounts } from './accounts.ts'
import { stack } from './stack.ts'

/** The value of `DEMO_IP_SECRET` in `supabase/config.jsonc`: local only, public. */
const DEMO_IP_SECRET = 'local-only-demo-ip-secret-never-on-a-hosted-project'

/** The value of `STRIPE_WEBHOOK_SECRET` in `supabase/config.jsonc`: local only, public. */
const WEBHOOK_SECRET = 'local-only-stripe-webhook'

/** Read by `demo-preview` only on the local stack (`DEMO_TRUST_TEST_IP` in `supabase/config.jsonc`). */
const TEST_IP_HEADER = 'X-Demo-Test-Ip'

/** The request to the demo function, from the browser. */
const DEMO_REQUEST = '**/functions/v1/demo-preview'

/** The documentation ranges of RFC 5737: never a real client. */
const DOCUMENTATION_RANGES = ['192.0.2', '198.51.100', '203.0.113'] as const

const BUCKETS = { demo: 'demo', outputs: 'showroom-outputs', rawUploads: 'raw-uploads' } as const

function adminClient() {
  return createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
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

/** The HMAC that `demo-preview` keeps of an IPv4 address (`client-ip.ts`). */
function ipHmac(ip: string): string {
  return createHmac('sha256', DEMO_IP_SECRET).update(`v4:${ip}`).digest('hex')
}

/** The ids of the demo attempts of an address. */
async function demoAttemptIds(ip: string): Promise<string[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      'select id from public.demo_attempts where ip_hmac = $1',
      [ipHmac(ip)],
    )
    return rows.map(({ id }) => id)
  })
}

/** A documentation address with no demo in the last 24 hours: an earlier run does not block it. */
async function freeTestIp(): Promise<string> {
  for (let tries = 0; tries < 100; tries++) {
    const range = DOCUMENTATION_RANGES[randomInt(DOCUMENTATION_RANGES.length)]
    const ip = `${range}.${String(randomInt(1, 255))}`
    const used = await withDb(async (db) => {
      const { rows } = await db.query(
        `select 1 from public.demo_attempts
          where ip_hmac = $1 and created_at > now() - interval '24 hours'`,
        [ipHmac(ip)],
      )
      return rows.length > 0
    })
    if (!used) return ip
  }
  throw new Error('No free documentation address for the demo')
}

async function findUserId(email: string): Promise<string | undefined> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>('select id from auth.users where email = $1', [
      email,
    ])
    return rows[0]?.id
  })
}

/** Removes every object under `path` of a bucket, at any depth. */
async function removeTree(bucketName: string, path: string) {
  const bucket = adminClient().storage.from(bucketName)
  const files: string[] = []
  const walk = async (folder: string) => {
    const { data, error } = await bucket.list(folder, { limit: 1000 })
    if (error) throw error
    for (const entry of data) {
      // A folder has no id in the listing of Storage.
      if (entry.id === null) await walk(`${folder}/${entry.name}`)
      else files.push(`${folder}/${entry.name}`)
    }
  }
  await walk(path)
  if (files.length === 0) return
  const { error } = await bucket.remove(files)
  if (error) throw error
}

async function removeDemoUploads(ip: string) {
  const files = (await demoAttemptIds(ip)).map((id) => `${id}.jpg`)
  if (files.length === 0) return
  const { error } = await adminClient().storage.from(BUCKETS.demo).remove(files)
  if (error) throw error
}

/**
 * Adds `visitor`: an anonymous visitor with a documentation address of its own, and an account that
 * no user has yet. After the test, removes their demo uploads, raw uploads and generated photos,
 * before `accounts` deletes the user.
 */
export const test = withAccounts.extend<{ visitor: Account & { ip: string } }>({
  visitor: async ({ accounts }, use) => {
    const ip = await freeTestIp()
    const account = accounts.invent()
    await use({ ...account, ip })

    await removeDemoUploads(ip)
    const userId = await findUserId(account.email)
    if (userId) {
      await removeTree(BUCKETS.rawUploads, userId)
      await removeTree(BUCKETS.outputs, userId)
    }
  },
})

/** Sends `ip` as the client address of the demo requests of the page, and of them only. */
export async function sendDemoFrom(page: Page, ip: string) {
  await page.route(DEMO_REQUEST, async (route) => {
    await route.continue({ headers: { ...route.request().headers(), [TEST_IP_HEADER]: ip } })
  })
}

/**
 * The line that the browser itself logs for the refusal of a second demo: the 429 of M5-US1's
 * contract, an answer the page expects, not an error of the app.
 */
function isDemoRefusal(text: string, url: string): boolean {
  return (
    /\/functions\/v1\/demo-preview$/.test(url) &&
    text ===
      'Failed to load resource: the server responded with a status of 429 (Too Many Requests)'
  )
}

/** Every uncaught page error and console error of the page, from now on. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    if (isDemoRefusal(message.text(), message.location().url)) return
    errors.push(`console: ${message.text()}`)
  })
  return errors
}

export async function expectNoHorizontalScroll(page: Page) {
  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(375)
}

export async function countVehicles(userId: string): Promise<number> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ count: number }>(
      'select count(*)::integer as count from public.vehicles where user_id = $1',
      [userId],
    )
    return rows[0]?.count ?? 0
  })
}

/** The number of `demo_completed` events, of every visitor: they have no user. */
export async function countDemoCompleted(): Promise<number> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ count: number }>(
      `select count(*)::integer as count from public.events where name = 'demo_completed'`,
    )
    return rows[0]?.count ?? 0
  })
}

/** The events of a user, with their properties as text. */
export async function readEvents(userId: string): Promise<{ name: string; properties: string }[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ name: string; properties: string }>(
      `select name, properties::text as properties from public.events
        where user_id = $1 order by created_at`,
      [userId],
    )
    return rows
  })
}

/** The header of Stripe: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. */
function stripeSignature(body: string): string {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex')
  return `t=${timestamp},v1=${signature}`
}

/**
 * Plays Stripe, which the simulated payment provider does not call: sends a signed
 * `checkout.session.completed` event for `sessionId` and `userId` to the webhook. Returns the status.
 */
export async function deliverCheckoutCompleted(sessionId: string, userId: string) {
  const body = JSON.stringify({
    id: `evt_${crypto.randomUUID()}`,
    object: 'event',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        mode: 'payment',
        status: 'complete',
        payment_status: 'paid',
        client_reference_id: userId,
      },
    },
  })
  const response = await fetch(`${stack.apiUrl}/functions/v1/stripe-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': stripeSignature(body) },
    body,
  })
  await response.body?.cancel()
  return response.status
}
