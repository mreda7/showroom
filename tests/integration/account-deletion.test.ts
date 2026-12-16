import { createClient, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import {
  handleDeleteAccount,
  type Bucket,
  type Store,
  type StoredFile,
} from '../../supabase/functions/delete-account/delete.ts'
import { openDatabase } from './support/database'
import { findUnsafeObjects } from './support/guard'
import { newTestEmail } from './support/sweep'

const FUNCTION = 'delete-account'
const RAW = 'raw-uploads'
const OUTPUTS = 'showroom-outputs'
const LOGOS = 'garage-logos'
const BUCKETS = [RAW, OUTPUTS, LOGOS]
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

interface Dealer {
  id: string
  email: string
  password: string
  client: SupabaseClient
  vehicles: string[]
}

interface Answer {
  status: number
  body: unknown
}

let db: Client
let admin: SupabaseClient
const created: string[] = []

function connect(key: string) {
  const { apiUrl } = inject('stack')
  return createClient(apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

async function signIn(email: string, password: string): Promise<SupabaseClient> {
  const client = connect(inject('stack').publishableKey)
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) throw error
  return client
}

async function store(bucket: string, path: string) {
  const bytes = bucket === LOGOS ? PNG : JPEG
  const { error } = await admin.storage.from(bucket).upload(path, bytes, {
    contentType: bucket === LOGOS ? 'image/png' : 'image/jpeg',
    upsert: true,
  })
  if (error) throw error
}

/** A vehicle with its files, its prefill, a task and its debit, as the owner of the tables. */
async function seedVehicle(dealer: Dealer, status: 'completed' | 'processing' = 'completed') {
  const id = crypto.randomUUID()
  const key = crypto.randomUUID()
  const originals = [`${dealer.id}/${key}/${crypto.randomUUID()}`]
  const outputs = [`${dealer.id}/${id}/0.jpg`, `${dealer.id}/${id}/1.jpg`]
  for (const path of originals) await store(RAW, path)
  for (const path of outputs) await store(OUTPUTS, path)
  await db.query(
    `insert into public.vehicles
      (id, user_id, idempotency_key, title, specs, original_photos, generated_photos, status,
        photos_expire_at)
    values ($1, $2, $3, 'Peugeot 308', '{"year": 2019}', $4, $5, $6,
      ${status === 'completed' ? `now() + interval '60 days'` : 'null'})`,
    [id, dealer.id, key, originals, status === 'completed' ? outputs : [], status],
  )
  await db.query(
    `insert into public.credit_ledger (user_id, amount, source, reason, reference, vehicle_id)
    values ($1, -1, 'trial', 'debit', $2, $3)`,
    [dealer.id, `vehicle:${id}`, id],
  )
  await db.query(
    `insert into public.vehicle_prefills (user_id, draft_id, status, make_model)
    values ($1, $2, 'succeeded', 'Peugeot 308')`,
    [dealer.id, key],
  )
  await db.query(
    `insert into public.vehicle_pack_tasks (vehicle_id, kind) values ($1, 'listing')
    on conflict do nothing`,
    [id],
  )
  dealer.vehicles.push(id)
  return id
}

/** A confirmed dealer, signed in, with a logo and a completed vehicle. */
async function seedDealer(): Promise<Dealer> {
  const email = newTestEmail()
  const password = crypto.randomUUID()
  const result = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (result.error) throw result.error
  const { id } = result.data.user
  created.push(id)
  const dealer: Dealer = {
    id,
    email,
    password,
    client: await signIn(email, password),
    vehicles: [],
  }
  await store(LOGOS, `${id}/logo`)
  await db.query('update public.garage_profiles set logo_path = $2 where user_id = $1', [
    id,
    `${id}/logo`,
  ])
  await seedVehicle(dealer)
  return dealer
}

async function count(sql: string, values: unknown[]): Promise<number> {
  const { rows } = await db.query<{ count: string }>(sql, values)
  return Number(rows[0]?.count ?? 0)
}

/** What names the dealer anywhere, table by table and bucket by bucket. */
async function traces(dealer: Dealer) {
  const byUser = (table: string, column = 'user_id') =>
    count(`select count(*) from ${table} where ${column}::text = $1`, [dealer.id])
  return {
    users: await byUser('auth.users', 'id'),
    identities: await byUser('auth.identities'),
    sessions: await byUser('auth.sessions'),
    refreshTokens: await byUser('auth.refresh_tokens'),
    garageProfiles: await byUser('public.garage_profiles'),
    vehicles: await byUser('public.vehicles'),
    tasks: await count(
      'select count(*) from public.vehicle_pack_tasks where vehicle_id = any($1::uuid[])',
      [dealer.vehicles],
    ),
    prefills: await byUser('public.vehicle_prefills'),
    files: await count(
      `select count(*) from storage.objects
      where bucket_id = any($2) and (storage.foldername(name))[1] = $1`,
      [dealer.id, BUCKETS],
    ),
  }
}

const NOTHING = {
  users: 0,
  identities: 0,
  sessions: 0,
  refreshTokens: 0,
  garageProfiles: 0,
  vehicles: 0,
  tasks: 0,
  prefills: 0,
  files: 0,
}

async function ledgerIds(userId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    'select id::text from public.credit_ledger where user_id = $1 order by id',
    [userId],
  )
  return rows.map(({ id }) => id)
}

async function trialClaimed(email: string): Promise<boolean> {
  return (
    (await count(
      `select count(*) from public.trial_claims
      where email_hash = encode(sha256(convert_to(public.canonical_email($1), 'UTF8')), 'hex')`,
      [email],
    )) === 1
  )
}

/** Calls the function with the session of `client`, and this owner header unless null. */
async function deleteAccount(client: SupabaseClient, owner: string | null): Promise<Answer> {
  const { data, error } = await client.functions.invoke<unknown>(FUNCTION, {
    method: 'POST',
    headers: owner === null ? {} : { 'X-Garage-Owner': owner },
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

const accessToken = async (client: SupabaseClient) =>
  (await client.auth.getSession()).data.session?.access_token ?? ''

/** The claims of an access token, unverified: the server verified it. */
function claimsOf(token: string): { session_id: string } {
  const payload = token.split('.')[1] ?? ''
  return JSON.parse(Buffer.from(payload, 'base64url').toString()) as { session_id: string }
}

/** Every file of the users of this file, in the three buckets. */
async function clearFiles() {
  for (const bucket of BUCKETS) {
    const { rows } = await db.query<{ name: string }>(
      `select name from storage.objects
      where bucket_id = $1 and (storage.foldername(name))[1] = any($2)`,
      [bucket, created],
    )
    if (rows.length === 0) continue
    const { error } = await admin.storage.from(bucket).remove(rows.map(({ name }) => name))
    if (error) throw error
  }
}

beforeAll(async () => {
  db = await openDatabase()
  admin = connect(inject('stack').secretKey)
})

afterAll(async () => {
  await clearFiles()
  // The deleted users are already gone.
  await db.query('delete from auth.users where id = any($1::uuid[])', [created])
  await db.end()
})

describe('deleting the account', () => {
  test('leaves nothing of the user, and keeps the ledger entries without owner', async () => {
    const dealer = await seedDealer()
    const ledger = await ledgerIds(dealer.id)
    expect(ledger.length).toBe(2)
    const before = await traces(dealer)
    expect(before.files).toBe(4)
    expect(before.users).toBe(1)

    expect(await deleteAccount(dealer.client, dealer.id)).toEqual({
      status: 200,
      body: { deleted: true },
    })

    expect(await traces(dealer)).toEqual(NOTHING)
    const { rows } = await db.query<{ id: string; user_id: string | null }>(
      'select id::text, user_id from public.credit_ledger where id = any($1::uuid[]) order by id',
      [ledger],
    )
    expect(rows).toEqual(ledger.map((id) => ({ id, user_id: null })))
    expect(await trialClaimed(dealer.email)).toBe(true)
  })

  test('the same email and password no longer sign in', async () => {
    const dealer = await seedDealer()
    expect((await deleteAccount(dealer.client, dealer.id)).status).toBe(200)

    const client = connect(inject('stack').publishableKey)
    const { error } = await client.auth.signInWithPassword({
      email: dealer.email,
      password: dealer.password,
    })
    expect(error?.code).toBe('invalid_credentials')
  })

  test('another device can no longer renew its session', async () => {
    const dealer = await seedDealer()
    const other = await signIn(dealer.email, dealer.password)
    expect((await deleteAccount(dealer.client, dealer.id)).status).toBe(200)

    const { data, error } = await other.auth.refreshSession()
    expect(error).not.toBeNull()
    expect(data.session).toBeNull()
  })

  test('leaves the rows and files of another user intact', async () => {
    const a = await seedDealer()
    const b = await seedDealer()
    const before = await traces(b)
    const ledger = await ledgerIds(b.id)

    expect((await deleteAccount(a.client, a.id)).status).toBe(200)

    expect(await traces(b)).toEqual(before)
    expect(before.files).toBe(4)
    expect(await ledgerIds(b.id)).toEqual(ledger)
    expect(await trialClaimed(b.email)).toBe(true)
  })

  test('files already removed by a failed call are not an error', async () => {
    const dealer = await seedDealer()
    // As after a call that removed the logo, then failed.
    const { error } = await admin.storage.from(LOGOS).remove([`${dealer.id}/logo`])
    if (error) throw error

    expect(await deleteAccount(dealer.client, dealer.id)).toEqual({
      status: 200,
      body: { deleted: true },
    })
    expect(await traces(dealer)).toEqual(NOTHING)
  })
})

describe('refusals', () => {
  test.each([
    ['without the owner header', null],
    ['for another user', 'other'],
  ])('%s answers wrong_user and deletes nothing', async (_, header) => {
    const dealer = await seedDealer()
    const other = await seedDealer()
    const before = await traces(dealer)

    expect(await deleteAccount(dealer.client, header === null ? null : other.id)).toEqual({
      status: 409,
      body: { error: 'wrong_user' },
    })
    expect(await traces(dealer)).toEqual(before)
    expect(before.users).toBe(1)
    expect((await traces(other)).users).toBe(1)
  })

  test('a sign-in older than 24 hours answers reauthentication_needed', async () => {
    const dealer = await seedDealer()
    const { session_id: sessionId } = claimsOf(await accessToken(dealer.client))
    await db.query(
      `update auth.mfa_amr_claims
      set created_at = now() - interval '25 hours', updated_at = now() - interval '25 hours'
      where session_id = $1`,
      [sessionId],
    )
    const { error } = await dealer.client.auth.refreshSession()
    if (error) throw error
    const before = await traces(dealer)

    expect(await deleteAccount(dealer.client, dealer.id)).toEqual({
      status: 403,
      body: { error: 'reauthentication_needed' },
    })
    expect(await traces(dealer)).toEqual(before)
  })

  test('a session opened by a recovery link answers reauthentication_needed', async () => {
    const dealer = await seedDealer()
    const link = await admin.auth.admin.generateLink({ type: 'recovery', email: dealer.email })
    if (link.error) throw link.error
    const client = connect(inject('stack').publishableKey)
    const verified = await client.auth.verifyOtp({
      type: 'recovery',
      token_hash: link.data.properties.hashed_token,
    })
    if (verified.error) throw verified.error
    const before = await traces(dealer)

    expect(await deleteAccount(client, dealer.id)).toEqual({
      status: 403,
      body: { error: 'reauthentication_needed' },
    })
    expect(await traces(dealer)).toEqual(before)
  })

  test('a processing vehicle answers processing and deletes nothing', async () => {
    const dealer = await seedDealer()
    await seedVehicle(dealer, 'processing')
    const before = await traces(dealer)

    expect(await deleteAccount(dealer.client, dealer.id)).toEqual({
      status: 409,
      body: { error: 'processing' },
    })
    expect(await traces(dealer)).toEqual(before)
    expect(before.files).toBe(7)
  })

  test('a visitor without a session answers unauthorized', async () => {
    const dealer = await seedDealer()
    const anonymous = connect(inject('stack').publishableKey)

    expect(await deleteAccount(anonymous, dealer.id)).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    expect((await traces(dealer)).users).toBe(1)
  })

  test('a method other than POST answers method_not_allowed', async () => {
    const dealer = await seedDealer()
    const { apiUrl, publishableKey } = inject('stack')
    const response = await fetch(`${apiUrl}/functions/v1/${FUNCTION}`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${await accessToken(dealer.client)}`,
        'X-Garage-Owner': dealer.id,
      },
    })

    expect(response.status).toBe(405)
    expect(await response.json()).toEqual({ error: 'method_not_allowed' })
    expect((await traces(dealer)).users).toBe(1)
  })

  test('the browser may send the owner header', async () => {
    const { apiUrl } = inject('stack')
    const response = await fetch(`${apiUrl}/functions/v1/${FUNCTION}`, { method: 'OPTIONS' })

    expect(response.status).toBeLessThan(300)
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('x-garage-owner')
  })
})

describe('the listing of the files of a user', () => {
  test('only the service role executes it', async () => {
    const { rows } = await db.query(
      `select role, has_function_privilege(role, 'public.user_storage_objects(uuid)', 'execute')
        as allowed
      from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    )
    expect(rows).toEqual([
      { role: 'anon', allowed: false },
      { role: 'authenticated', allowed: false },
      { role: 'service_role', allowed: true },
    ])
  })

  test('lists the files of the user in the three buckets, and nobody else’s', async () => {
    const a = await seedDealer()
    await seedDealer()

    const { data, error } = await admin.rpc('user_storage_objects', { owner: a.id })
    if (error) throw error
    const listed = (data as { bucket_id: string; name: string }[])
      .map(({ bucket_id: bucket, name }) => `${bucket}/${name}`)
      .sort()
    const { rows } = await db.query<{ path: string }>(
      `select bucket_id || '/' || name as path from storage.objects
      where bucket_id = any($2) and (storage.foldername(name))[1] = $1 order by 1`,
      [a.id, BUCKETS],
    )
    expect(listed).toEqual(rows.map(({ path }) => path).sort())
    expect(new Set(listed.map((path) => path.split('/')[0]))).toEqual(new Set(BUCKETS))
  })

  test('a signed-in user cannot call it', async () => {
    const dealer = await seedDealer()
    const { error } = await dealer.client.rpc('user_storage_objects', { owner: dealer.id })
    expect(error?.code).toBe('42501')
  })

  test('the guard finds no unsafe object', async () => {
    expect(await findUnsafeObjects(db)).toEqual([])
  })
})

/** An unsigned token with this sign-in: the fake store stands for the verification. */
function token(amr: { method: string; timestamp: number }[]): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ sub: 'owner', amr })}.signature`
}

const now = () => Math.floor(Date.now() / 1000)
const FRESH = token([{ method: 'password', timestamp: now() - 60 }])

/** A user `owner` with these files, and the calls the handler made. */
function fakeStore(files: StoredFile[], options: { failRemoval?: number; failDeletion?: number }) {
  const state = { files: [...files], user: true, removals: [] as string[][], deletions: 0 }
  let removals = 0
  const fake: Store = {
    findUser: async () => (state.user ? 'owner' : null),
    hasProcessingVehicle: async () => false,
    listFiles: async () => state.files.slice(0, 1000),
    remove: async (bucket: Bucket, names: string[]) => {
      removals += 1
      if (removals === options.failRemoval) throw new Error(`remove failed for ${names[0] ?? ''}`)
      state.removals.push(names)
      state.files = state.files.filter(
        (file) => file.bucket !== bucket || !names.includes(file.name),
      )
    },
    deleteUser: async () => {
      state.deletions += 1
      if (state.deletions === options.failDeletion) throw new Error('delete failed for owner')
      state.user = false
    },
  }
  return { fake, state }
}

const request = (authorization = FRESH) =>
  new Request(`https://functions.example.test/${FUNCTION}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${authorization}`, 'X-Garage-Owner': 'owner' },
  })

const filesOf = (bucket: Bucket, total: number): StoredFile[] =>
  Array.from({ length: total }, (_, index) => ({ bucket, name: `owner/${bucket}-${index}` }))

describe('a failure midway', () => {
  test('removes the files in batches of 100 per bucket', async () => {
    const { fake, state } = fakeStore([...filesOf(RAW, 250), ...filesOf(LOGOS, 1)], {})

    const answer = await handleDeleteAccount(request(), fake)

    expect(await answer.json()).toEqual({ deleted: true })
    expect(state.removals.map((names) => names.length).sort((x, y) => y - x)).toEqual([
      100, 100, 50, 1,
    ])
    expect(state.files).toEqual([])
    expect(state.user).toBe(false)
  })

  test('a failed batch keeps the user and answers unexpected; a second call completes', async () => {
    const { fake, state } = fakeStore([...filesOf(RAW, 150), ...filesOf(OUTPUTS, 2)], {
      failRemoval: 2,
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const failed = await handleDeleteAccount(request(), fake)
      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: 'unexpected' })
      expect(state.user).toBe(true)
      expect(state.deletions).toBe(0)
      expect(state.files.length).toBeGreaterThan(0)
      expect(state.files.length).toBeLessThan(152)
      expect(logged.mock.calls).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
    } finally {
      logged.mockRestore()
    }

    const completed = await handleDeleteAccount(request(), fake)
    expect(await completed.json()).toEqual({ deleted: true })
    expect(state.files).toEqual([])
    expect(state.user).toBe(false)
  })

  test('a failed deletion of the user answers unexpected; a second call completes', async () => {
    const { fake, state } = fakeStore(filesOf(OUTPUTS, 3), { failDeletion: 1 })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const failed = await handleDeleteAccount(request(), fake)
      expect(failed.status).toBe(500)
      expect(state.files).toEqual([])
      expect(state.user).toBe(true)
      expect(logged.mock.calls).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
    } finally {
      logged.mockRestore()
    }

    const completed = await handleDeleteAccount(request(), fake)
    expect(completed.status).toBe(200)
    expect(state.user).toBe(false)
  })

  test('files that keep coming back stop after 10 rounds, and a retry continues', async () => {
    const { fake, state } = fakeStore([], {})
    let listings = 0
    fake.listFiles = async () => {
      listings += 1
      return listings <= 12 ? filesOf(RAW, 1) : []
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const failed = await handleDeleteAccount(request(), fake)
      expect(failed.status).toBe(500)
      expect(state.removals.length).toBe(10)
      expect(state.user).toBe(true)
    } finally {
      logged.mockRestore()
    }

    expect((await handleDeleteAccount(request(), fake)).status).toBe(200)
    expect(state.user).toBe(false)
  })

  test.each([
    ['older than 24 hours', [{ method: 'password', timestamp: now() - 25 * 3600 }]],
    [
      'opened by a recovery link',
      [
        { method: 'password', timestamp: now() - 3600 },
        { method: 'recovery', timestamp: now() - 60 },
      ],
    ],
    ['without a sign-in', []],
  ])('a session %s deletes nothing', async (_, amr) => {
    const { fake, state } = fakeStore(filesOf(RAW, 1), {})
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const answer = await handleDeleteAccount(request(token(amr)), fake)
      expect(answer.status).toBe(403)
      expect(await answer.json()).toEqual({ error: 'reauthentication_needed' })
    } finally {
      logged.mockRestore()
    }
    expect(state.removals).toEqual([])
    expect(state.user).toBe(true)
  })

  test('a recent Google sign-in is accepted', async () => {
    const { fake, state } = fakeStore([], {})
    const google = token([{ method: 'oauth', timestamp: now() - 60 }])

    expect((await handleDeleteAccount(request(google), fake)).status).toBe(200)
    expect(state.user).toBe(false)
  })
})
