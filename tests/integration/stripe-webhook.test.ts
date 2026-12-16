import { createHmac } from 'node:crypto'

import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import {
  handleWebhook,
  type Store,
  UnknownSession,
} from '../../supabase/functions/stripe-webhook/webhook.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'
import { newTestEmail } from './support/sweep'

const FUNCTION = 'stripe-webhook'
/** The value of `STRIPE_WEBHOOK_SECRET` in `supabase/config.jsonc`: local only, public. */
const SECRET = 'local-only-stripe-webhook' // gitleaks:allow
const ENV: Record<string, string> = { STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_MODE: 'test' }
const get = (name: string) => ENV[name]

interface LedgerRow {
  user_id: string | null
  amount: number
  source: string
  reason: string
  expires_at: Date | null
  reference: string
}

let db: Client
let actors: TestActors
const extraUsers: string[] = []

async function newUser(): Promise<string> {
  const created = await actors.admin.auth.admin.createUser({
    email: newTestEmail(),
    password: crypto.randomUUID(),
    email_confirm: true,
  })
  if (created.error) throw created.error
  extraUsers.push(created.data.user.id)
  return created.data.user.id
}

/** The store of the function, on the real database, through the service role as index.ts. */
const store: Store = {
  async ownerOf(sessionId) {
    const { data, error } = await actors.admin
      .from('checkout_sessions')
      .select('user_id')
      .eq('stripe_session_id', sessionId)
      .maybeSingle<{ user_id: string }>()
    if (error) throw error
    return data?.user_id ?? null
  },
  async offerOf(sessionId) {
    const { data, error } = await actors.admin
      .from('checkout_sessions')
      .select('offer')
      .eq('stripe_session_id', sessionId)
      .maybeSingle<{ offer: 'discovery' | 'starter' | 'pro' }>()
    if (error) throw error
    return data?.offer ?? null
  },
  async grant(sessionId) {
    const { error } = await actors.admin.rpc('grant_checkout', { session: sessionId })
    if (error?.message === 'unknown_session') throw new UnknownSession()
    if (error) throw error
  },
  async close(sessionId, status) {
    const { error } = await actors.admin
      .from('checkout_sessions')
      .update({ status })
      .eq('stripe_session_id', sessionId)
      .eq('status', 'open')
    if (error) throw error
  },
}

/** The real store, which records each call: a test can check that nothing was read or written. */
function spyStore() {
  const calls: string[] = []
  const spied: Store = {
    ownerOf: (id) => (calls.push('ownerOf'), store.ownerOf(id)),
    offerOf: (id) => (calls.push('offerOf'), store.offerOf(id)),
    grant: (id) => (calls.push('grant'), store.grant(id)),
    close: (id, status) => (calls.push('close'), store.close(id, status)),
  }
  return { store: spied, calls }
}

interface EventOptions {
  id?: string
  type?: string
  livemode?: boolean
  mode?: string
  paymentStatus?: string
  clientReferenceId?: string | null
  metadata?: Record<string, string>
}

function eventBody(
  sessionId: string,
  userId: string,
  {
    id = `evt_${crypto.randomUUID()}`,
    type = 'checkout.session.completed',
    livemode = false,
    mode = 'payment',
    paymentStatus = 'paid',
    clientReferenceId = userId,
    metadata = {},
  }: EventOptions = {},
): string {
  return JSON.stringify({
    id,
    object: 'event',
    type,
    livemode,
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        mode,
        status: 'complete',
        payment_status: paymentStatus,
        client_reference_id: clientReferenceId,
        customer_details: { email: 'buyer@example.test', name: 'Garage Test' },
        metadata,
      },
    },
  })
}

/** The header of Stripe: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. */
function sign(body: string, { secret = SECRET, ageSeconds = 0, extra = [] as string[] } = {}) {
  const timestamp = Math.floor(Date.now() / 1000) - ageSeconds
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return [`t=${timestamp}`, ...extra, `v1=${signature}`].join(',')
}

function request(
  body: string,
  { signature = sign(body) as string | null, method = 'POST' } = {},
): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (signature !== null) headers['Stripe-Signature'] = signature
  return new Request(`https://functions.example.test/${FUNCTION}`, {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
  })
}

async function answer(response: Response) {
  return { status: response.status, body: (await response.json()) as unknown }
}

async function deliver(body: string, using: Store = store, env = get) {
  return answer(await handleWebhook(request(body), using, env, Date.now()))
}

const RECEIVED = { status: 200, body: { received: true } }
const IGNORED = { status: 200, body: { ignored: true } }

/** Inserts a row as the owner of the table: setup only. Returns its Stripe session id. */
async function seedRow(userId: string, { status = 'open', credits = 10 } = {}): Promise<string> {
  const sessionId = `cs_test_${crypto.randomUUID().replaceAll('-', '')}`
  await db.query(
    `insert into public.checkout_sessions (user_id, offer, credits, stripe_session_id, status)
    values ($1, 'discovery', $2, $3, $4)`,
    [userId, credits, sessionId, status],
  )
  return sessionId
}

async function statusOf(sessionId: string): Promise<string | undefined> {
  const { rows } = await db.query<{ status: string }>(
    'select status from public.checkout_sessions where stripe_session_id = $1',
    [sessionId],
  )
  return rows[0]?.status
}

async function purchasesOf(userId: string): Promise<LedgerRow[]> {
  const { rows } = await db.query<LedgerRow>(
    `select user_id, amount, source, reason, expires_at, reference from public.credit_ledger
    where user_id = $1 and source = 'purchase' order by created_at, reference`,
    [userId],
  )
  return rows
}

async function purchaseBalanceOf(userId: string): Promise<number> {
  const { rows } = await db.query<{ purchase: number }>(
    'select purchase from public.credit_balances where user_id = $1',
    [userId],
  )
  return rows[0]?.purchase ?? 0
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  for (const id of extraUsers) {
    const { error } = await actors.admin.auth.admin.deleteUser(id)
    if (error) throw error
  }
  await actors.cleanup()
  await db.end()
})

describe('the four cases of the ticket', () => {
  test('a bad signature: 400, and nothing is read or written', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)
    const { store: spied, calls } = spyStore()

    const signatures = [null, sign(body, { secret: 'not-the-webhook-secret' }), 'v1=abc', 't=1']
    for (const signature of signatures) {
      const response = await handleWebhook(request(body, { signature }), spied, get, Date.now())
      expect(await answer(response)).toEqual({ status: 400, body: { error: 'bad_signature' } })
    }

    expect(calls).toEqual([])
    expect(await purchasesOf(user)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')
  })

  test('the same event twice: granted once', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)

    expect(await deliver(body)).toEqual(RECEIVED)
    expect(await deliver(body)).toEqual(RECEIVED)

    expect(await purchasesOf(user)).toHaveLength(1)
    expect(await purchaseBalanceOf(user)).toBe(10)
  })

  test('an unpaid session: 200, no grant, and the row stays open', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user, { paymentStatus: 'unpaid' }))).toEqual(RECEIVED)

    expect(await purchasesOf(user)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')
  })

  test('a failure: 500, and the retry grants exactly once', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)
    let failures = 1
    const failing: Store = {
      ...store,
      async grant(id) {
        if (failures > 0) {
          failures -= 1
          throw new Error('connection lost')
        }
        return store.grant(id)
      },
    }

    expect(await deliver(body, failing)).toEqual({ status: 500, body: { error: 'unexpected' } })
    expect(await purchasesOf(user)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')

    expect(await deliver(body, failing)).toEqual(RECEIVED)
    expect(await deliver(body, failing)).toEqual(RECEIVED)
    expect(await purchasesOf(user)).toHaveLength(1)
    expect(await statusOf(sessionId)).toBe('complete')
  })
})

describe('the signature', () => {
  test('a timestamp more than 300 s old: 400', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)

    const old = request(body, { signature: sign(body, { ageSeconds: 301 }) })
    expect(await answer(await handleWebhook(old, store, get, Date.now()))).toEqual({
      status: 400,
      body: { error: 'bad_signature' },
    })
    expect(await purchasesOf(user)).toEqual([])
  })

  test('a body changed after signing: 400', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const signed = eventBody(sessionId, user, { paymentStatus: 'unpaid' })
    const changed = eventBody(sessionId, user)

    const response = await handleWebhook(
      request(changed, { signature: sign(signed) }),
      store,
      get,
      Date.now(),
    )
    expect(await answer(response)).toEqual({ status: 400, body: { error: 'bad_signature' } })
    expect(await purchasesOf(user)).toEqual([])
  })

  test('any v1 value may match: a rolled secret keeps working', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)
    const signature = sign(body, { extra: [`v1=${'0'.repeat(64)}`, `v0=${'1'.repeat(64)}`] })

    const response = await handleWebhook(request(body, { signature }), store, get, Date.now())
    expect(await answer(response)).toEqual(RECEIVED)
    expect(await purchasesOf(user)).toHaveLength(1)
  })

  test('without STRIPE_WEBHOOK_SECRET: 503, so Stripe retries', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const { store: spied, calls } = spyStore()

    expect(await deliver(eventBody(sessionId, user), spied, () => undefined)).toEqual({
      status: 503,
      body: { error: 'webhook_unavailable' },
    })
    expect(calls).toEqual([])
  })

  test('a body over 256 KB: 413; another method: 405', async () => {
    const { store: spied, calls } = spyStore()
    const big = JSON.stringify({ padding: 'x'.repeat(256 * 1024) })

    const tooBig = await handleWebhook(request(big), spied, get, Date.now())
    expect(tooBig.status).toBe(413)
    await tooBig.body?.cancel()
    const wrongMethod = await handleWebhook(
      request('', { method: 'GET', signature: null }),
      spied,
      get,
      Date.now(),
    )
    expect(wrongMethod.status).toBe(405)
    await wrongMethod.body?.cancel()
    expect(calls).toEqual([])
  })
})

describe('the grant', () => {
  test('10 credits that never expire, counted as purchased, and the row is complete', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user))).toEqual(RECEIVED)

    expect(await purchasesOf(user)).toEqual([
      {
        user_id: user,
        amount: 10,
        source: 'purchase',
        reason: 'grant',
        expires_at: null,
        reference: `checkout:${sessionId}`,
      },
    ])
    expect(await purchaseBalanceOf(user)).toBe(10)
    expect(await statusOf(sessionId)).toBe('complete')
  })

  test('the credits come from the row, never from the event metadata', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user, { credits: 7 })

    const body = eventBody(sessionId, user, { metadata: { credits: '99', user_id: user } })
    expect(await deliver(body)).toEqual(RECEIVED)

    expect((await purchasesOf(user)).map(({ amount }) => amount)).toEqual([7])
  })

  test('another event for the same session: no second entry', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user))).toEqual(RECEIVED)
    const succeeded = eventBody(sessionId, user, {
      type: 'checkout.session.async_payment_succeeded',
    })
    expect(await deliver(succeeded)).toEqual(RECEIVED)
    expect(await deliver(eventBody(sessionId, user))).toEqual(RECEIVED)

    expect(await purchasesOf(user)).toHaveLength(1)
  })

  test('two concurrent deliveries: one entry', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const body = eventBody(sessionId, user)

    const results = await Promise.all([
      deliver(body),
      deliver(body),
      deliver(eventBody(sessionId, user)),
    ])

    expect(results).toEqual([RECEIVED, RECEIVED, RECEIVED])
    expect(await purchasesOf(user)).toHaveLength(1)
  })

  test('an async payment that succeeds grants', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    const pending = eventBody(sessionId, user, { paymentStatus: 'unpaid' })
    expect(await deliver(pending)).toEqual(RECEIVED)
    expect(await purchasesOf(user)).toEqual([])
    const succeeded = eventBody(sessionId, user, {
      type: 'checkout.session.async_payment_succeeded',
    })
    expect(await deliver(succeeded)).toEqual(RECEIVED)

    expect(await purchaseBalanceOf(user)).toBe(10)
    expect(await statusOf(sessionId)).toBe('complete')
  })

  test('two paid sessions of one user: both credited', async () => {
    const user = await newUser()
    const first = await seedRow(user, { status: 'expired' })
    const second = await seedRow(user)

    expect(await deliver(eventBody(first, user))).toEqual(RECEIVED)
    expect(await deliver(eventBody(second, user))).toEqual(RECEIVED)

    expect((await purchasesOf(user)).map(({ reference }) => reference).sort()).toEqual(
      [`checkout:${first}`, `checkout:${second}`].sort(),
    )
    expect(await purchaseBalanceOf(user)).toBe(20)
  })
})

describe('expired and failed sessions', () => {
  test('an expired session: the row becomes expired', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    const body = eventBody(sessionId, user, {
      type: 'checkout.session.expired',
      paymentStatus: 'unpaid',
    })
    expect(await deliver(body)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('expired')
    expect(await purchasesOf(user)).toEqual([])
  })

  test('a failed async payment: the row becomes failed', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    const body = eventBody(sessionId, user, {
      type: 'checkout.session.async_payment_failed',
      paymentStatus: 'unpaid',
    })
    expect(await deliver(body)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('failed')
    expect(await purchasesOf(user)).toEqual([])
  })

  test('a paid session stays complete when a late expiry arrives', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user))).toEqual(RECEIVED)
    const expired = eventBody(sessionId, user, { type: 'checkout.session.expired' })
    expect(await deliver(expired)).toEqual(RECEIVED)

    expect(await statusOf(sessionId)).toBe('complete')
    expect(await purchaseBalanceOf(user)).toBe(10)
  })
})

describe('ignored events', () => {
  test('an unknown session: ignored', async () => {
    const user = await newUser()

    const body = eventBody(`cs_test_${crypto.randomUUID().replaceAll('-', '')}`, user)
    expect(await deliver(body)).toEqual(IGNORED)
    expect(await purchasesOf(user)).toEqual([])
  })

  test('a deleted account: ignored, so Stripe does not retry forever', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const { error } = await actors.admin.auth.admin.deleteUser(user)
    if (error) throw error
    extraUsers.splice(extraUsers.indexOf(user), 1)

    expect(await deliver(eventBody(sessionId, user))).toEqual(IGNORED)
    const { rows } = await db.query('select 1 from public.credit_ledger where reference = $1', [
      `checkout:${sessionId}`,
    ])
    expect(rows).toEqual([])
  })

  test('a client_reference_id that does not match: ignored', async () => {
    const user = await newUser()
    const other = await newUser()
    const sessionId = await seedRow(user)

    for (const clientReferenceId of [other, null]) {
      expect(await deliver(eventBody(sessionId, user, { clientReferenceId }))).toEqual(IGNORED)
    }
    const expired = eventBody(sessionId, user, {
      type: 'checkout.session.expired',
      clientReferenceId: other,
    })
    expect(await deliver(expired)).toEqual(IGNORED)

    expect(await purchasesOf(user)).toEqual([])
    expect(await purchasesOf(other)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')
  })

  test('a livemode that is not the mode of the environment: ignored', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user, { livemode: true }))).toEqual(IGNORED)
    const live = (name: string) => (name === 'STRIPE_MODE' ? 'live' : get(name))
    expect(await deliver(eventBody(sessionId, user), store, live)).toEqual(IGNORED)

    expect(await purchasesOf(user)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')
  })

  test('another event type or another mode: ignored', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    expect(await deliver(eventBody(sessionId, user, { type: 'invoice.paid' }))).toEqual(IGNORED)
    expect(await deliver(eventBody(sessionId, user, { mode: 'subscription' }))).toEqual(IGNORED)

    expect(await purchasesOf(user)).toEqual([])
    expect(await statusOf(sessionId)).toBe('open')
  })

  test('the logs hold the code and the status only', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing: Store = {
      ...store,
      grant: () => Promise.reject(new Error(`failed for ${sessionId}`)),
    }
    try {
      await deliver(eventBody(sessionId, user, { clientReferenceId: crypto.randomUUID() }))
      await deliver(eventBody(sessionId, user), failing)
      const lines = logged.mock.calls.map((args) => args.join(' '))
      expect(lines.length).toBeGreaterThanOrEqual(2)
      for (const line of lines) {
        expect(Object.keys(JSON.parse(line) as object).sort()).toEqual(['error', 'status'])
        expect(line).not.toContain(sessionId)
        expect(line).not.toContain(user)
      }
    } finally {
      logged.mockRestore()
    }
  })
})

describe('grant_checkout', () => {
  test('only the service role may execute it', async () => {
    const { rows } = await db.query(
      `select role, has_function_privilege(role, 'public.grant_checkout(text)', 'execute') as grant
      from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    )
    const call = await actors.userB.client.rpc('grant_checkout', { session: 'cs_test_x' })

    expect(rows).toEqual([
      { role: 'anon', grant: false },
      { role: 'authenticated', grant: false },
      { role: 'service_role', grant: true },
    ])
    expect(call.error?.code).toBe('42501')
  })

  test('says whether it granted, and raises unknown_session', async () => {
    const user = await newUser()
    const sessionId = await seedRow(user)

    const first = await actors.admin.rpc('grant_checkout', { session: sessionId })
    const second = await actors.admin.rpc('grant_checkout', { session: sessionId })
    const unknown = await actors.admin.rpc('grant_checkout', { session: 'cs_test_unknown' })

    expect(first.data).toEqual([{ granted: true }])
    expect(second.data).toEqual([{ granted: false }])
    expect(unknown.error?.message).toBe('unknown_session')
  })
})

describe('the local function', () => {
  test('a signed event in the format of the acceptance test grants the purchase', async () => {
    const { apiUrl } = inject('stack')
    const user = await newUser()
    const sessionId = await seedRow(user)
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
          client_reference_id: user,
        },
      },
    })

    const response = await fetch(`${apiUrl}/functions/v1/${FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(body) },
      body,
    })

    expect({ status: response.status, body: await response.json() }).toEqual(RECEIVED)
    expect(await purchaseBalanceOf(user)).toBe(10)
    expect(await statusOf(sessionId)).toBe('complete')
  })
})
