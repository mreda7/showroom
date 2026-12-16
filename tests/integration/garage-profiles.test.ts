import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase, rollBackAfter } from './support/database'
import { newTestEmail } from './support/sweep'

interface GarageProfile {
  id: string
  user_id: string
  garage_name: string | null
  phone: string | null
  logo_path: string | null
  stripe_customer_id: string | null
  utm: unknown
  created_at: string
}

let db: Client
let actors: TestActors

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await actors.cleanup()
  await db.end()
})

/** What the administrator sees, so what is really stored. */
async function readProfiles(userId: string): Promise<GarageProfile[]> {
  const { data, error } = await actors.admin
    .from('garage_profiles')
    .select()
    .eq('user_id', userId)
    .overrideTypes<GarageProfile[], { merge: false }>()
  if (error) throw error
  return data
}

async function readProfile(userId: string): Promise<GarageProfile> {
  const [profile, ...others] = await readProfiles(userId)
  if (!profile || others.length > 0) throw new Error('The user does not have exactly one profile')
  return profile
}

describe('creation with the user', () => {
  /** Creates a user with this metadata, and returns the profile that comes with it. */
  async function signUp(metadata?: object): Promise<GarageProfile> {
    const { data, error } = await actors.admin.auth.admin.createUser({
      email: newTestEmail(),
      password: crypto.randomUUID(),
      email_confirm: true,
      user_metadata: metadata,
    })
    if (error) throw error
    try {
      return await readProfile(data.user.id)
    } finally {
      await actors.admin.auth.admin.deleteUser(data.user.id)
    }
  }

  test('the profile holds the name of the garage, and nothing else', async () => {
    expect(await signUp({ garage_name: 'Garage Test' })).toEqual({
      id: expect.any(String) as string,
      user_id: expect.any(String) as string,
      garage_name: 'Garage Test',
      phone: null,
      logo_path: null,
      stripe_customer_id: null,
      utm: null,
      created_at: expect.any(String) as string,
    })
  })

  test.each([
    ['spaces', '  Garage  Test  '],
    ['tabs and line breaks', '\t\r\n Garage  Test \n\t'],
    ['the no-break spaces of French', '  Garage  Test  '],
  ])('the name is trimmed of %s', async (_, name) => {
    expect((await signUp({ garage_name: name })).garage_name).toBe('Garage  Test')
  })

  test.each([
    ['missing metadata', undefined],
    ['a missing name', {}],
    ['a null name', { garage_name: null }],
    ['an empty name', { garage_name: '' }],
    ['a blank name', { garage_name: ' \t\n  ' }],
    ['a number', { garage_name: 42 }],
    ['a boolean', { garage_name: true }],
    ['an object', { garage_name: { name: 'Garage Test' } }],
    ['a list', { garage_name: ['Garage Test'] }],
  ])('%s gives a null name', async (_, metadata) => {
    expect((await signUp(metadata)).garage_name).toBeNull()
  })

  test('a long name is cut to 80 characters, then trimmed again', async () => {
    const keep = async (name: string) => (await signUp({ garage_name: name })).garage_name

    expect(await keep('é'.repeat(80))).toBe('é'.repeat(80))
    expect(await keep('é'.repeat(81))).toBe('é'.repeat(80))
    expect(await keep(`  ${'a'.repeat(79)} b`)).toBe('a'.repeat(79))
  })

  test('metadata cannot fill another column', async () => {
    const forged = {
      id: crypto.randomUUID(),
      user_id: actors.userB.id,
      phone: '0102030405',
      logo_path: `${actors.userB.id}/logo.png`,
      stripe_customer_id: 'cus_forged',
      utm: { source: 'forged' },
      created_at: '2000-01-01T00:00:00Z',
    }
    const profile = await signUp(forged)

    expect(profile).toMatchObject({
      garage_name: null,
      phone: null,
      logo_path: null,
      stripe_customer_id: null,
      utm: null,
    })
    expect(profile.id).not.toBe(forged.id)
    expect(profile.user_id).not.toBe(forged.user_id)
    expect(new Date(profile.created_at).getFullYear()).toBeGreaterThan(2000)
  })

  test('a second profile for the same user is refused', async () => {
    const before = await readProfile(actors.userA.id)
    const { error } = await actors.admin
      .from('garage_profiles')
      .insert({ user_id: actors.userA.id, garage_name: 'Second' })

    expect(error?.code).toBe('23505')
    expect(await readProfiles(actors.userA.id)).toEqual([before])
  })

  test('the profile is deleted with the user', async () => {
    const profile = await signUp({ garage_name: 'Garage Test' })

    expect(await readProfiles(profile.user_id)).toEqual([])
  })

  test('the migration gives one profile with a null name to each existing user', async () => {
    const directory = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))
    const file = readdirSync(directory).find((name) => name.endsWith('_garage_profiles.sql'))
    if (!file) throw new Error('The migration of garage_profiles is missing')

    await rollBackAfter(db, async () => {
      await db.query(`
        drop table public.garage_profiles cascade;
        drop function public.create_garage_profile() cascade;
      `)
      await db.query(
        `update auth.users set raw_user_meta_data = '{"garage_name": "Old"}' where id = $1`,
        [actors.userA.id],
      )
      await db.query(readFileSync(directory + file, 'utf8'))

      const { rows } = await db.query(
        `select users.id, count(profiles.id)::int as profiles, max(garage_name) as name
        from auth.users left join public.garage_profiles as profiles on user_id = users.id
        where users.id = any($1) group by users.id`,
        [[actors.userA.id, actors.userB.id]],
      )
      expect(rows).toHaveLength(2)
      expect(rows).toEqual(
        expect.arrayContaining([
          { id: actors.userA.id, profiles: 1, name: null },
          { id: actors.userB.id, profiles: 1, name: null },
        ]),
      )
    })
  })
})

describe('access of the client', () => {
  let ofA: GarageProfile
  let ofB: GarageProfile

  const asA = () => actors.userA.client.from('garage_profiles')
  const updateOfA = (values: object) => asA().update(values).eq('user_id', actors.userA.id)

  beforeEach(async () => {
    const { error } = await actors.admin
      .from('garage_profiles')
      .update({ garage_name: 'Before', phone: null, logo_path: null })
      .in('user_id', [actors.userA.id, actors.userB.id])
    if (error) throw error
    ofA = await readProfile(actors.userA.id)
    ofB = await readProfile(actors.userB.id)
  })

  async function expectNothingChanged() {
    expect(await readProfiles(actors.userA.id)).toEqual([ofA])
    expect(await readProfiles(actors.userB.id)).toEqual([ofB])
  }

  test('each user reads exactly their profile', async () => {
    const a = await asA().select()
    const b = await actors.userB.client.from('garage_profiles').select()

    expect(a.error).toBeNull()
    expect(a.data).toEqual([ofA])
    expect(b.error).toBeNull()
    expect(b.data).toEqual([ofB])
  })

  test('A updates the name and the phone of their profile', async () => {
    const values = { garage_name: 'Garage A', phone: '01 02 03 04 05' }
    const { error } = await updateOfA(values)

    expect(error).toBeNull()
    expect(await readProfile(actors.userA.id)).toEqual({ ...ofA, ...values })
    expect(await readProfile(actors.userB.id)).toEqual(ofB)
  })

  test('A neither reads nor updates the profile of B', async () => {
    const read = await asA().select().eq('user_id', actors.userB.id)
    const update = await asA()
      .update({ garage_name: 'Forged' })
      .eq('user_id', actors.userB.id)
      .select()

    expect(read).toMatchObject({ error: null, data: [] })
    expect(update).toMatchObject({ error: null, data: [] })
    await expectNothingChanged()
  })

  test.each([
    ['id', () => crypto.randomUUID()],
    ['user_id', () => actors.userB.id],
    ['stripe_customer_id', () => 'cus_forged'],
    ['utm', () => ({ source: 'forged' })],
    ['created_at', () => '2000-01-01T00:00:00Z'],
    // Only the function garage-logo writes it, after it stored a checked image.
    ['logo_path', () => `${actors.userA.id}/logo`],
  ])('A cannot update %s, alone or with an allowed column', async (column, forge) => {
    const alone = await updateOfA({ [column]: forge() })
    const together = await updateOfA({ garage_name: 'Forged', [column]: forge() })

    expect(alone.error?.code).toBe('42501')
    expect(together.error?.code).toBe('42501')
    await expectNothingChanged()
  })

  test('A cannot insert, upsert or delete', async () => {
    const values = { user_id: actors.userA.id, garage_name: 'Forged' }
    const insert = await asA().insert(values)
    const upsert = await asA().upsert(values, { onConflict: 'user_id' })
    const remove = await asA().delete().eq('user_id', actors.userA.id)

    expect(insert.error?.code).toBe('42501')
    expect(upsert.error?.code).toBe('42501')
    expect(remove.error?.code).toBe('42501')
    await expectNothingChanged()
  })

  test('the visitor is denied', async () => {
    const table = () => actors.anonymous.from('garage_profiles')
    const answers = [
      await table().select(),
      await table().update({ garage_name: 'Forged' }).eq('user_id', actors.userA.id),
      await table().insert({ user_id: actors.userA.id }),
      await table().delete().eq('user_id', actors.userA.id),
    ]

    expect(answers.map(({ error }) => error?.code)).toEqual(['42501', '42501', '42501', '42501'])
    await expectNothingChanged()
  })

  test.each<[string, () => Partial<GarageProfile>]>([
    ['null values', () => ({ garage_name: null, phone: null })],
    ['a name of 1 character', () => ({ garage_name: 'é' })],
    ['a name of 80 characters', () => ({ garage_name: 'é'.repeat(80) })],
    ['a mobile phone', () => ({ phone: '06 12 34 56 78' })],
    ['a landline phone', () => ({ phone: '09 87 65 43 21' })],
  ])('accepts %s', async (_, values) => {
    const { error } = await updateOfA(values())

    expect(error).toBeNull()
    expect(await readProfile(actors.userA.id)).toEqual({ ...ofA, ...values() })
  })

  test.each<[string, () => Partial<GarageProfile>]>([
    ['an empty name', () => ({ garage_name: '' })],
    ['a name of 81 characters', () => ({ garage_name: 'a'.repeat(81) })],
    ['a name that starts with a space', () => ({ garage_name: ' Garage' })],
    ['a name that ends with a no-break space', () => ({ garage_name: 'Garage ' })],
    ['an empty phone', () => ({ phone: '' })],
    ['a phone without spaces', () => ({ phone: '0612345678' })],
    ['a phone with dots', () => ({ phone: '06.12.34.56.78' })],
    ['an international phone', () => ({ phone: '+33 6 12 34 56 78' })],
    ['a phone that starts with 00', () => ({ phone: '00 12 34 56 78' })],
    ['a phone with a digit too many', () => ({ phone: '06 12 34 56 789' })],
    ['a phone with a digit too few', () => ({ phone: '06 12 34 56 7' })],
    ['a phone with a space around it', () => ({ phone: ' 06 12 34 56 78' })],
    ['a phone with a line break after it', () => ({ phone: '06 12 34 56 78\n' })],
    ['a phone with letters', () => ({ phone: '06 12 34 56 AB' })],
  ])('refuses %s', async (_, values) => {
    const { error } = await updateOfA(values())

    expect(error?.code).toBe('23514')
    await expectNothingChanged()
  })
})

describe('the logo path, as the function garage-logo writes it', () => {
  const setLogoPath = (logoPath: string | null) =>
    actors.admin
      .from('garage_profiles')
      .update({ logo_path: logoPath })
      .eq('user_id', actors.userA.id)

  afterAll(async () => {
    const { error } = await setLogoPath(null)
    if (error) throw error
  })

  test.each<[string, () => string | null]>([
    ['null', () => null],
    ['the fixed path of the owner', () => `${actors.userA.id}/logo`],
  ])('accepts %s', async (_, logoPath) => {
    const { error } = await setLogoPath(logoPath())

    expect(error).toBeNull()
    expect((await readProfile(actors.userA.id)).logo_path).toBe(logoPath())
  })

  test.each<[string, () => string]>([
    ['an empty path', () => ''],
    ['the path of B', () => `${actors.userB.id}/logo`],
    ['another name', () => `${actors.userA.id}/logo.png`],
    ['a path without the slash', () => `${actors.userA.id}logo`],
    ['a path with ..', () => `${actors.userA.id}/../${actors.userB.id}/logo`],
    ['a path with encoded dots', () => `${actors.userA.id}/%2e%2e/${actors.userB.id}/logo`],
    ['a subfolder', () => `${actors.userA.id}/logo/logo`],
  ])('refuses %s', async (_, logoPath) => {
    await setLogoPath(null)
    const { error } = await setLogoPath(logoPath())

    expect(error?.code).toBe('23514')
    expect((await readProfile(actors.userA.id)).logo_path).toBeNull()
  })
})

test('the phone rule does not check the rows written before it', async () => {
  const { rows } = await db.query<{ validated: boolean }>(
    `select convalidated as validated from pg_constraint
    where conrelid = 'public.garage_profiles'::regclass and pg_get_constraintdef(oid) like '%phone ~%'`,
  )

  expect(rows).toEqual([{ validated: false }])
})

test('two profiles cannot share a Stripe customer', async () => {
  await rollBackAfter(db, async () => {
    const update = (userId: string) =>
      db.query(
        `update public.garage_profiles set stripe_customer_id = 'cus_test' where user_id = $1`,
        [userId],
      )
    await update(actors.userA.id)

    await expect(update(actors.userB.id)).rejects.toMatchObject({ code: '23505' })
  })
})

describe('the campaign of the sign-up', () => {
  const UTM = { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'spring-2027' }
  const createdIds: string[] = []

  afterAll(async () => {
    for (const id of createdIds) await actors.admin.auth.admin.deleteUser(id)
  })

  /** A confirmed user created with this metadata, and a client signed in as this user. */
  async function createUser(metadata?: object) {
    const credentials = { email: newTestEmail(), password: crypto.randomUUID() }
    const { data, error } = await actors.admin.auth.admin.createUser({
      ...credentials,
      email_confirm: true,
      user_metadata: metadata,
    })
    if (error) throw error
    createdIds.push(data.user.id)
    const { apiUrl, publishableKey } = inject('stack')
    const client = createClient(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const signedIn = await client.auth.signInWithPassword(credentials)
    if (signedIn.error) throw signedIn.error
    return { id: data.user.id, client }
  }

  const utmOf = async (userId: string) => (await readProfile(userId)).utm

  test('valid values are stored with the account', async () => {
    const { id } = await createUser({ garage_name: 'Garage Test', utm: UTM })

    expect(await readProfile(id)).toMatchObject({ garage_name: 'Garage Test', utm: UTM })
  })

  test('values are lowered, and invalid ones and other keys dropped', async () => {
    const { id } = await createUser({
      garage_name: 'Garage Test',
      utm: { utm_source: 'Salon', utm_medium: 'a@b', utm_term: 'used car', gclid: 'abc' },
    })

    expect(await utmOf(id)).toEqual({ utm_source: 'salon' })
  })

  test.each([
    ['no utm', { garage_name: 'Garage Test' }],
    ['invalid values only', { garage_name: 'Garage Test', utm: { utm_source: '=1+1' } }],
    ['a list', { garage_name: 'Garage Test', utm: ['salon'] }],
    ['a string', { garage_name: 'Garage Test', utm: 'salon' }],
  ])('%s gives a null utm, and the sign-up succeeds', async (_case, metadata) => {
    const { id } = await createUser(metadata)

    expect(await readProfile(id)).toMatchObject({ garage_name: 'Garage Test', utm: null })
  })

  test('the stored value is always a valid campaign', async () => {
    await rollBackAfter(db, async () => {
      await expect(
        db.query(
          `update public.garage_profiles set utm = '{"utm_source": "Salon"}' where user_id = $1`,
          [actors.userA.id],
        ),
      ).rejects.toMatchObject({ code: '23514' })
    })
    await rollBackAfter(db, async () => {
      await expect(
        db.query(
          `update public.garage_profiles set utm = '{"utm_source": "@"}' where user_id = $1`,
          [actors.userA.id],
        ),
      ).rejects.toMatchObject({ code: '23514' })
    })
  })

  describe('after a first sign-in with Google', () => {
    test('an update of the metadata within the hour sets the campaign, and keeps the metadata', async () => {
      const user = await createUser({ full_name: 'Fictitious Name' })
      const before = await readProfile(actors.userB.id)

      const { error } = await user.client.auth.updateUser({ data: { utm: UTM } })

      expect(error).toBeNull()
      expect(await utmOf(user.id)).toEqual(UTM)
      expect(await readProfile(actors.userB.id)).toEqual(before)
      const { data } = await actors.admin.auth.admin.getUserById(user.id)
      expect(data.user?.user_metadata).toMatchObject({ full_name: 'Fictitious Name', utm: UTM })
    })

    test('a second update never overwrites the first campaign', async () => {
      const user = await createUser()
      await user.client.auth.updateUser({ data: { utm: UTM } })

      const { error } = await user.client.auth.updateUser({
        data: { utm: { utm_source: 'other' } },
      })

      expect(error).toBeNull()
      expect(await utmOf(user.id)).toEqual(UTM)
    })

    test('the campaign of an email sign-up is never replaced', async () => {
      const user = await createUser({ garage_name: 'Garage Test', utm: UTM })

      await user.client.auth.updateUser({ data: { utm: { utm_source: 'other' } } })

      expect(await utmOf(user.id)).toEqual(UTM)
    })

    test('a profile older than an hour is never attributed', async () => {
      const user = await createUser()
      await db.query(
        `update public.garage_profiles set created_at = now() - interval '61 minutes' where user_id = $1`,
        [user.id],
      )

      const { error } = await user.client.auth.updateUser({ data: { utm: UTM } })

      expect(error).toBeNull()
      expect(await utmOf(user.id)).toBeNull()
    })

    test('invalid values set nothing, and the update succeeds', async () => {
      const user = await createUser()

      const { error } = await user.client.auth.updateUser({ data: { utm: { utm_source: '@' } } })

      expect(error).toBeNull()
      expect(await utmOf(user.id)).toBeNull()
    })

    test('the trigger is not executable by any role', async () => {
      const { rows } = await db.query(
        `select role from unnest(array['public', 'anon', 'authenticated', 'service_role']) as role
        where has_function_privilege(role, 'public.set_garage_campaign()', 'execute')`,
      )
      expect(rows).toEqual([])
    })
  })
})

test.each<[string, unknown]>([
  ['a full campaign', { utm_source: 'salon', utm_medium: 'print', utm_campaign: 'spring-2027' }],
  ['one key of 64 characters', { utm_source: 'a'.repeat(64) }],
  ['65 characters', { utm_source: 'a'.repeat(65) }],
  ['uppercase', { utm_source: 'Salon' }],
  ['spaces around', { utm_source: ' salon' }],
  ['a leading -', { utm_source: '-salon' }],
  ['an @', { utm_source: 'a@b' }],
  ['a line break at the end', { utm_source: 'salon\n' }],
  ['a number', { utm_source: 1 }],
  ['a JSON null value', { utm_source: null }],
  ['another key', { utm_source: 'salon', utm_term: 'x' }],
  ['an empty object', {}],
  ['a list', ['salon']],
  ['a string', 'salon'],
  ['a JSON null', null],
])('the column accepts %s exactly when campaign_of gives it back', async (_case, utm) => {
  const value = JSON.stringify(utm)
  const { rows } = await db.query<{ valid: boolean }>(
    'select public.campaign_of($1::jsonb) is not distinct from $1::jsonb as valid',
    [value],
  )
  const update = rollBackAfter(db, () =>
    db.query('update public.garage_profiles set utm = $2::jsonb where user_id = $1', [
      actors.userA.id,
      value,
    ]),
  )

  if (rows[0]?.valid) await expect(update).resolves.toBeDefined()
  else await expect(update).rejects.toMatchObject({ code: '23514' })
})
