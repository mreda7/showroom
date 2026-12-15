import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const BUCKET = 'garage-logos'
const MAX_BYTES = 2_097_152

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]

/** A signature, then filler bytes up to the size. The server only reads the signature. */
function image(signature: number[], size = 64, fill = 1): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size).fill(fill)
  bytes.set(signature)
  return bytes
}

const png = (size?: number, fill?: number) => image(PNG_SIGNATURE, size, fill)
const jpeg = (size?: number, fill?: number) => image(JPEG_SIGNATURE, size, fill)

interface Answer {
  status: number
  body: unknown
}

let db: Client
let actors: TestActors
const logoOf = (userId: string) => `${userId}/logo`

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await actors.admin.storage
    .from(BUCKET)
    .remove([logoOf(actors.userA.id), logoOf(actors.userB.id), `${actors.userA.id}/moved`])
  await actors.cleanup()
  await db.end()
})

/** Sends the bytes to the function, as the client of the form will. */
async function sendLogo(
  client: SupabaseClient,
  bytes: Uint8Array<ArrayBuffer>,
  declaredType = 'image/png',
  owner?: string,
): Promise<Answer> {
  const { data, error } = await client.functions.invoke<unknown>('garage-logo', {
    body: new Blob([bytes], { type: declaredType }),
    headers: { 'Content-Type': declaredType, ...(owner ? { 'X-Garage-Owner': owner } : {}) },
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

/** What is really stored: the bytes and type of the logo, and the path in the profile. */
async function readState(userId: string) {
  const { rows } = await db.query<{ logo_path: string | null }>(
    'select logo_path from public.garage_profiles where user_id = $1',
    [userId],
  )
  const objects = await db.query<{ name: string; mimetype: string | null }>(
    `select name, metadata ->> 'mimetype' as mimetype from storage.objects
    where bucket_id = $1 and (storage.foldername(name))[1] = $2 order by name`,
    [BUCKET, userId],
  )
  const download = await actors.admin.storage.from(BUCKET).download(logoOf(userId))
  const bytes = download.data ? new Uint8Array(await download.data.arrayBuffer()) : null
  return { logoPath: rows[0]?.logo_path ?? null, objects: objects.rows, bytes }
}

/** Gives the user this logo, through the function. */
async function setLogo(
  user: { id: string; client: SupabaseClient },
  bytes: Uint8Array<ArrayBuffer>,
) {
  const answer = await sendLogo(user.client, bytes)
  if (answer.status !== 200) throw new Error(`The logo was refused: ${answer.status}`)
}

test('the bucket is private, and accepts only PNG and JPEG up to 2 MB', async () => {
  const { rows } = await db.query('select * from storage.buckets where id = $1', [BUCKET])

  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    id: BUCKET,
    name: BUCKET,
    public: false,
    file_size_limit: String(MAX_BYTES),
    allowed_mime_types: ['image/png', 'image/jpeg'],
  })
})

describe('upload through the function', () => {
  beforeEach(async () => {
    await actors.admin.storage.from(BUCKET).remove([logoOf(actors.userA.id)])
    await db.query('update public.garage_profiles set logo_path = null where user_id = $1', [
      actors.userA.id,
    ])
  })

  test.each([
    ['a PNG', png(), 'image/png'],
    ['a JPEG', jpeg(), 'image/jpeg'],
  ])('%s is stored under the prefix of the user, with its real type', async (_, bytes, type) => {
    // The declared type is ignored: only the bytes count.
    const answer = await sendLogo(actors.userA.client, bytes, 'application/octet-stream')

    expect(answer).toEqual({ status: 200, body: { path: logoOf(actors.userA.id) } })
    expect(await readState(actors.userA.id)).toEqual({
      logoPath: logoOf(actors.userA.id),
      objects: [{ name: logoOf(actors.userA.id), mimetype: type }],
      bytes,
    })
  })

  test('a new logo replaces the old one at the same path', async () => {
    await setLogo(actors.userA, png(64, 1))
    const answer = await sendLogo(actors.userA.client, jpeg(128, 2), 'image/jpeg')

    expect(answer).toEqual({ status: 200, body: { path: logoOf(actors.userA.id) } })
    expect(await readState(actors.userA.id)).toEqual({
      logoPath: logoOf(actors.userA.id),
      objects: [{ name: logoOf(actors.userA.id), mimetype: 'image/jpeg' }],
      bytes: jpeg(128, 2),
    })
  })

  test('a logo of exactly 2 MB is accepted', async () => {
    const bytes = png(MAX_BYTES)
    const answer = await sendLogo(actors.userA.client, bytes)

    expect(answer.status).toBe(200)
    expect((await readState(actors.userA.id)).bytes).toEqual(bytes)
  })

  describe('refused, and nothing changes', () => {
    let before: Awaited<ReturnType<typeof readState>>

    beforeEach(async () => {
      await setLogo(actors.userA, png(64, 7))
      before = await readState(actors.userA.id)
    })

    test('a file over 2 MB', async () => {
      const answer = await sendLogo(actors.userA.client, png(MAX_BYTES + 1))

      expect(answer).toEqual({ status: 413, body: { error: 'too_large' } })
      expect(await readState(actors.userA.id)).toEqual(before)
    })

    test('a file over 2 MB sent without its length', async () => {
      const { apiUrl, publishableKey } = inject('stack')
      const { data } = await actors.userA.client.auth.getSession()
      const bytes = png(MAX_BYTES + 1)
      const response = await fetch(`${apiUrl}/functions/v1/garage-logo`, {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${data.session?.access_token ?? ''}`,
          'Content-Type': 'image/png',
        },
        // A stream has no declared length: the server must count the bytes.
        body: new Blob([bytes]).stream(),
        duplex: 'half',
      } as RequestInit)

      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 413,
        body: { error: 'too_large' },
      })
      expect(await readState(actors.userA.id)).toEqual(before)
    })

    test.each<[string, Uint8Array<ArrayBuffer>, string]>([
      ['an empty body', new Uint8Array(0), 'image/png'],
      ['text declared as PNG', new TextEncoder().encode('not an image, only text'), 'image/png'],
      ['a GIF', image([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'image/gif'],
      ['a WebP', image([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), 'image/webp'],
      [
        'an SVG',
        new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        'image/svg+xml',
      ],
      ['a truncated PNG signature', new Uint8Array(PNG_SIGNATURE.slice(0, 7)), 'image/png'],
      ['a truncated JPEG signature', new Uint8Array(JPEG_SIGNATURE.slice(0, 2)), 'image/jpeg'],
    ])('%s', async (_, bytes, declaredType) => {
      const answer = await sendLogo(actors.userA.client, bytes, declaredType)

      expect(answer).toEqual({ status: 415, body: { error: 'unsupported_type' } })
      expect(await readState(actors.userA.id)).toEqual(before)
    })

    test('a session of another account than the one that chose the file', async () => {
      const beforeB = await readState(actors.userB.id)
      const answer = await sendLogo(actors.userB.client, png(64, 8), 'image/png', actors.userA.id)

      expect(answer).toEqual({ status: 409, body: { error: 'wrong_user' } })
      expect(await readState(actors.userA.id)).toEqual(before)
      expect(await readState(actors.userB.id)).toEqual(beforeB)
    })

    test('a visitor without a session', async () => {
      const answer = await sendLogo(actors.anonymous, png())

      expect(answer).toEqual({ status: 401, body: { error: 'unauthorized' } })
      expect(await readState(actors.userA.id)).toEqual(before)
    })

    test('a method other than POST', async () => {
      const { apiUrl, publishableKey } = inject('stack')
      const { data } = await actors.userA.client.auth.getSession()
      const headers = {
        apikey: publishableKey,
        Authorization: `Bearer ${data.session?.access_token ?? ''}`,
      }

      for (const method of ['GET', 'PUT', 'DELETE']) {
        const response = await fetch(`${apiUrl}/functions/v1/garage-logo`, {
          method,
          headers,
          ...(method === 'PUT' ? { body: png() } : {}),
        })
        expect(response.status).toBe(405)
        expect(await response.json()).toEqual({ error: 'method_not_allowed' })
      }
      expect(await readState(actors.userA.id)).toEqual(before)
    })
  })

  test('the owner named by the client must be the user of the session', async () => {
    const answer = await sendLogo(actors.userA.client, png(), 'image/png', actors.userA.id)

    expect(answer).toEqual({ status: 200, body: { path: logoOf(actors.userA.id) } })
  })

  test('the preflight of the browser is answered', async () => {
    const { apiUrl } = inject('stack')
    const response = await fetch(`${apiUrl}/functions/v1/garage-logo`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.test',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'authorization, apikey, content-type, x-client-info, x-garage-owner',
      },
    })

    expect(response.ok).toBe(true)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    const allowed = response.headers.get('access-control-allow-headers')?.toLowerCase() ?? ''
    for (const header of [
      'authorization',
      'apikey',
      'content-type',
      'x-client-info',
      'x-garage-owner',
    ]) {
      expect(allowed).toContain(header)
    }
  })
})

describe('access through the Storage API', () => {
  const logoA = png(64, 3)
  const logoB = png(64, 4)
  let beforeA: Awaited<ReturnType<typeof readState>>
  let beforeB: Awaited<ReturnType<typeof readState>>

  beforeAll(async () => {
    await setLogo(actors.userA, logoA)
    await setLogo(actors.userB, logoB)
  })

  beforeEach(async () => {
    beforeA = await readState(actors.userA.id)
    beforeB = await readState(actors.userB.id)
    expect(beforeA.bytes).toEqual(logoA)
    expect(beforeB.bytes).toEqual(logoB)
  })

  async function expectNothingChanged() {
    expect(await readState(actors.userA.id)).toEqual(beforeA)
    expect(await readState(actors.userB.id)).toEqual(beforeB)
  }

  const bucketOf = (client: SupabaseClient) => client.storage.from(BUCKET)

  test('A signs their logo for 60 seconds, and the URL gives the bytes', async () => {
    const { data, error } = await bucketOf(actors.userA.client).createSignedUrl(
      logoOf(actors.userA.id),
      60,
    )

    expect(error).toBeNull()
    const response = await fetch(data?.signedUrl ?? '')
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(logoA)
    // The token of the URL says how long it lives.
    const token = new URL(data?.signedUrl ?? '').searchParams.get('token') ?? ''
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      iat: number
      exp: number
    }
    expect(claims.exp - claims.iat).toBe(60)
  })

  test('A lists and downloads only their own folder', async () => {
    const own = await bucketOf(actors.userA.client).list(actors.userA.id)
    const download = await bucketOf(actors.userA.client).download(logoOf(actors.userA.id))

    expect(own.error).toBeNull()
    expect(own.data?.map((file) => file.name)).toEqual(['logo'])
    expect(new Uint8Array((await download.data?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(
      logoA,
    )
  })

  test('A cannot sign, download or list anything of B', async () => {
    const bucket = bucketOf(actors.userA.client)
    const sign = await bucket.createSignedUrl(logoOf(actors.userB.id), 60)
    const signMany = await bucket.createSignedUrls([logoOf(actors.userB.id)], 60)
    const download = await bucket.download(logoOf(actors.userB.id))
    const list = await bucket.list(actors.userB.id)
    const listRoot = await bucket.list()

    expect(sign.data).toBeNull()
    expect(sign.error).not.toBeNull()
    expect(signMany.data?.some((entry) => entry.signedUrl)).not.toBe(true)
    expect(download.data).toBeNull()
    expect(download.error).not.toBeNull()
    expect(list.data ?? []).toEqual([])
    expect((listRoot.data ?? []).map((entry) => entry.name)).not.toContain(actors.userB.id)
  })

  test('a refused read looks the same whether the object exists or not', async () => {
    const bucket = bucketOf(actors.userA.client)
    const missing = `${actors.userB.id}/missing`
    const answer = async (path: string) => {
      const sign = await bucket.createSignedUrl(path, 60)
      const download = await bucket.download(path)
      return {
        sign: { data: sign.data, message: sign.error?.message },
        download: { data: download.data, message: download.error?.message },
      }
    }

    expect(await answer(logoOf(actors.userB.id))).toEqual(await answer(missing))
  })

  test('A cannot copy, move, overwrite or delete anything of B', async () => {
    const bucket = bucketOf(actors.userA.client)
    const pathA = logoOf(actors.userA.id)
    const pathB = logoOf(actors.userB.id)

    const answers = [
      await bucket.copy(pathB, `${actors.userA.id}/moved`),
      await bucket.copy(pathA, pathB),
      await bucket.move(pathB, `${actors.userA.id}/moved`),
      await bucket.upload(pathB, png(64, 9), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathB, png(64, 9), { contentType: 'image/png' }),
      await bucket.upload(`${actors.userB.id}/other`, png(64, 9), { contentType: 'image/png' }),
    ]
    const removal = await bucket.remove([pathB])

    expect(answers.map(({ error }) => error !== null)).toEqual(answers.map(() => true))
    expect(removal.data ?? []).toEqual([])
    await expectNothingChanged()
  })

  test('A cannot write through the Storage API, even in their own folder', async () => {
    const bucket = bucketOf(actors.userA.client)
    const pathA = logoOf(actors.userA.id)

    const answers = [
      await bucket.upload(pathA, png(64, 9), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathA, png(64, 9), { contentType: 'image/png' }),
      await bucket.upload(`${actors.userA.id}/other`, png(64, 9), { contentType: 'image/png' }),
      await bucket.move(pathA, `${actors.userA.id}/moved`),
      await bucket.copy(pathA, `${actors.userA.id}/moved`),
    ]
    const removal = await bucket.remove([pathA])

    expect(answers.map(({ error }) => error !== null)).toEqual(answers.map(() => true))
    expect(removal.data ?? []).toEqual([])
    await expectNothingChanged()
  })

  test('the visitor can do nothing on the bucket', async () => {
    const bucket = bucketOf(actors.anonymous)
    const pathB = logoOf(actors.userB.id)

    const reads = [await bucket.createSignedUrl(pathB, 60), await bucket.download(pathB)]
    const list = await bucket.list(actors.userB.id)
    const listRoot = await bucket.list()
    const writes = [
      await bucket.upload(pathB, png(64, 9), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathB, png(64, 9), { contentType: 'image/png' }),
      await bucket.upload(`${actors.userB.id}/other`, png(64, 9), { contentType: 'image/png' }),
      await bucket.copy(pathB, `${actors.userB.id}/moved`),
      await bucket.move(pathB, `${actors.userB.id}/moved`),
    ]
    const removal = await bucket.remove([pathB])
    const publicUrl = await fetch(bucket.getPublicUrl(pathB).data.publicUrl)

    expect(reads.map(({ data, error }) => ({ data, refused: error !== null }))).toEqual(
      reads.map(() => ({ data: null, refused: true })),
    )
    expect(list.data ?? []).toEqual([])
    expect(listRoot.data ?? []).toEqual([])
    expect(writes.map(({ error }) => error !== null)).toEqual(writes.map(() => true))
    expect(removal.data ?? []).toEqual([])
    expect(publicUrl.ok).toBe(false)
    await expectNothingChanged()
  })
})
