import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'

import { handleUpload, type Store } from '../../supabase/functions/raw-upload/upload.ts'
import { createTestActors, type TestActors } from './support/actors'
import { openDatabase } from './support/database'

const BUCKET = 'raw-uploads'
const MAX_BYTES = 2_097_152

// Minimal images: the server reads only the headers, so the pixel data is filler.

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const be16 = (value: number) => [(value >> 8) & 0xff, value & 0xff]
const be32 = (value: number) => [...be16(value >>> 16), ...be16(value)]
const le16 = (value: number) => [value & 0xff, (value >> 8) & 0xff]
const le24 = (value: number) => [...le16(value), (value >> 16) & 0xff]
const le32 = (value: number) => [...le16(value), ...le16(value >>> 16)]

type Part = number[]

interface Options {
  width?: number
  height?: number
  /** Total size in bytes, reached with filler pixel data. */
  size?: number
  /** Bytes of the filler, to tell two images apart. */
  fill?: number
}

/** Pads with filler data so that `head + filler + tail` has `size` bytes. */
function assemble(
  head: Part,
  tail: Part,
  fillerHeader: (length: number) => Part,
  options: Options,
) {
  const { size, fill = 1 } = options
  const fixed = head.length + fillerHeader(0).length + tail.length
  const fillerLength = size === undefined ? 16 : size - fixed
  const bytes = new Uint8Array(fixed + fillerLength).fill(fill)
  bytes.set([...head, ...fillerHeader(fillerLength)])
  bytes.set(tail, bytes.length - tail.length)
  return bytes
}

const pngChunk = (type: string, data: Part = []) => [
  ...be32(data.length),
  ...ascii(type),
  ...data,
  ...[0, 0, 0, 0],
]
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function png(options: Options = {}, extra: Part = []) {
  const { width = 64, height = 48 } = options
  const header = pngChunk('IHDR', [...be32(width), ...be32(height), 8, 2, 0, 0, 0])
  // The filler is the data of an IDAT chunk; its CRC is part of the tail.
  return assemble(
    [...PNG_SIGNATURE, ...header, ...extra],
    [0, 0, 0, 0, ...pngChunk('IEND')],
    (length) => [...be32(length), ...ascii('IDAT')],
    options,
  )
}

const jpegSegment = (marker: number, data: Part) => [
  0xff,
  marker,
  ...be16(data.length + 2),
  ...data,
]

function jpeg(options: Options = {}, extra: Part = []) {
  const { width = 64, height = 48 } = options
  const frame = jpegSegment(0xc0, [8, ...be16(height), ...be16(width), 1, 1, 0x11, 0])
  const scan = jpegSegment(0xda, [1, 1, 0, 0, 63, 0])
  // The filler is the entropy-coded data after the scan header.
  return assemble(
    [0xff, 0xd8, 0xff, 0xe0, ...be16(16), ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
    [0xff, 0xd9],
    () => [...extra, ...frame, ...scan],
    options,
  )
}

const riffChunk = (type: string, data: Part) => [
  ...ascii(type),
  ...le32(data.length),
  ...data,
  ...(data.length % 2 ? [0] : []),
]

/** A lossy WebP (`VP8 `), the format of a browser canvas; with `extended`, inside a `VP8X` file. */
function webp(options: Options = {}, extra: Part = [], extended = false) {
  const { width = 64, height = 48 } = options
  const before = extended
    ? riffChunk('VP8X', [0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)])
    : []
  const frameHeader = [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]
  const bytes = assemble(
    [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'), ...before],
    extra,
    (length) => [...ascii('VP8 '), ...le32(frameHeader.length + length), ...frameHeader],
    options,
  )
  bytes.set(le32(bytes.length - 8), 4)
  return bytes
}

/** A lossless WebP (`VP8L`). */
function webpLossless(width: number, height: number) {
  const bits = (width - 1) | ((height - 1) << 14)
  const data = [0x2f, ...le32(bits), 0, 0, 0]
  const bytes = new Uint8Array([
    ...ascii('RIFF'),
    0,
    0,
    0,
    0,
    ...ascii('WEBP'),
    ...riffChunk('VP8L', data),
  ])
  bytes.set(le32(bytes.length - 8), 4)
  return bytes
}

// A TIFF block with one IFD that points to GPS data, as phones write it.
const EXIF_WITH_GPS = [
  ...ascii('MM'),
  ...be16(42),
  ...be32(8),
  ...be16(1),
  ...be16(0x8825),
  ...be16(4),
  ...be32(1),
  ...be32(26),
  ...be32(0),
]
const XMP = ascii(
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>',
)
const XMP_KEYWORD = ascii('XML:com.adobe.xmp')

interface Answer {
  status: number
  body: unknown
}

interface Target {
  draftId?: string
  photoId?: string
  owner?: string
  declaredType?: string
}

let db: Client
let actors: TestActors
const pathOf = (userId: string, draftId: string, photoId: string) =>
  `${userId}/${draftId}/${photoId}`

/** Every object of the bucket under the folder of the user, with its type. */
async function objectsOf(userId: string) {
  const { rows } = await db.query<{ name: string; mimetype: string | null }>(
    `select name, metadata ->> 'mimetype' as mimetype from storage.objects
    where bucket_id = $1 and (storage.foldername(name))[1] = $2 order by name`,
    [BUCKET, userId],
  )
  return rows
}

async function bytesAt(path: string): Promise<Uint8Array | null> {
  const { data } = await actors.admin.storage.from(BUCKET).download(path)
  return data ? new Uint8Array(await data.arrayBuffer()) : null
}

/** Objects and bytes of the user: what a refused request must leave unchanged. */
async function readState(userId: string) {
  const objects = await objectsOf(userId)
  const bytes = await Promise.all(objects.map(({ name }) => bytesAt(name)))
  return { objects, bytes }
}

async function clear(...userIds: string[]) {
  for (const userId of userIds) {
    const names = (await objectsOf(userId)).map(({ name }) => name)
    if (names.length === 0) continue
    const { error } = await actors.admin.storage.from(BUCKET).remove(names)
    if (error) throw error
  }
}

/** Stores photos directly as the administrator: setup only, never the access under test. */
async function seed(userId: string, draftId: string, count: number): Promise<string[]> {
  const paths = Array.from({ length: count }, () => pathOf(userId, draftId, crypto.randomUUID()))
  await Promise.all(
    paths.map(async (path) => {
      const { error } = await actors.admin.storage
        .from(BUCKET)
        .upload(path, png(), { contentType: 'image/png' })
      if (error) throw error
    }),
  )
  return paths
}

/** Sends the bytes to the function, as the client of the photo picker will. */
async function sendPhoto(
  client: SupabaseClient,
  bytes: Uint8Array,
  target: Target = {},
): Promise<Answer> {
  const { draftId, photoId, owner, declaredType = 'image/jpeg' } = target
  const headers: Record<string, string> = { 'Content-Type': declaredType }
  if (draftId !== undefined) headers['X-Draft-Id'] = draftId
  if (photoId !== undefined) headers['X-Photo-Id'] = photoId
  if (owner !== undefined) headers['X-Garage-Owner'] = owner
  const { data, error } = await client.functions.invoke<unknown>('raw-upload', {
    body: new Blob([new Uint8Array(bytes)], { type: declaredType }),
    headers,
  })
  if (!error) return { status: 200, body: data }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response
    return { status: response.status, body: await response.json() }
  }
  throw error
}

async function accessToken(client: SupabaseClient): Promise<string> {
  const { data } = await client.auth.getSession()
  return data.session?.access_token ?? ''
}

beforeAll(async () => {
  db = await openDatabase()
  actors = await createTestActors()
})

afterAll(async () => {
  await clear(actors.userA.id, actors.userB.id)
  await actors.cleanup()
  await db.end()
})

test('the bucket is private, and accepts only JPEG, PNG and WebP up to 2 MB', async () => {
  const { rows } = await db.query('select * from storage.buckets where id = $1', [BUCKET])

  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    id: BUCKET,
    name: BUCKET,
    public: false,
    file_size_limit: String(MAX_BYTES),
    allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
  })
})

describe('upload through the function', () => {
  let draftId: string
  let photoId: string
  const target = () => ({ draftId, photoId })

  beforeEach(async () => {
    await clear(actors.userA.id, actors.userB.id)
    draftId = crypto.randomUUID()
    photoId = crypto.randomUUID()
  })

  test.each([
    ['a JPEG', jpeg(), 'image/jpeg'],
    ['a PNG', png(), 'image/png'],
    ['a lossy WebP', webp(), 'image/webp'],
    ['an extended WebP', webp({}, [], true), 'image/webp'],
    ['a lossless WebP', webpLossless(64, 48), 'image/webp'],
  ])('%s is stored under the user and the draft, with its real type', async (_, bytes, type) => {
    // The declared type is ignored: only the bytes count.
    const answer = await sendPhoto(actors.userA.client, bytes, {
      ...target(),
      declaredType: 'application/octet-stream',
    })

    const path = pathOf(actors.userA.id, draftId, photoId)
    expect(answer).toEqual({ status: 200, body: { path } })
    expect(await objectsOf(actors.userA.id)).toEqual([{ name: path, mimetype: type }])
    expect(await bytesAt(path)).toEqual(bytes)
  })

  test('the same photo sent again replaces the object (retry)', async () => {
    await sendPhoto(actors.userA.client, png({ fill: 1 }), target())
    const answer = await sendPhoto(actors.userA.client, jpeg({ fill: 2 }), target())

    const path = pathOf(actors.userA.id, draftId, photoId)
    expect(answer).toEqual({ status: 200, body: { path } })
    expect(await objectsOf(actors.userA.id)).toEqual([{ name: path, mimetype: 'image/jpeg' }])
    expect(await bytesAt(path)).toEqual(jpeg({ fill: 2 }))
  })

  test.each([
    ['JPEG', jpeg],
    ['PNG', png],
    ['WebP', webp],
  ])('a %s of exactly 2 MB is accepted', async (_, make) => {
    const bytes = make({ size: MAX_BYTES })
    expect(bytes.length).toBe(MAX_BYTES)

    const answer = await sendPhoto(actors.userA.client, bytes, target())

    expect(answer.status).toBe(200)
    expect(await bytesAt(pathOf(actors.userA.id, draftId, photoId))).toEqual(bytes)
  })

  test('an image of exactly 1024 × 1024 px is accepted', async () => {
    for (const make of [jpeg, png, webp]) {
      const answer = await sendPhoto(actors.userA.client, make({ width: 1024, height: 1024 }), {
        draftId,
        photoId: crypto.randomUUID(),
      })
      expect(answer.status).toBe(200)
    }
  })

  test('the owner named by the client must be the user of the session', async () => {
    const answer = await sendPhoto(actors.userA.client, jpeg(), {
      ...target(),
      owner: actors.userA.id,
    })

    expect(answer.status).toBe(200)
  })

  describe('refused, and nothing is stored', () => {
    let beforeA: Awaited<ReturnType<typeof readState>>
    let beforeB: Awaited<ReturnType<typeof readState>>

    beforeEach(async () => {
      // One photo already in the draft: a refusal must keep it as it is.
      await seed(actors.userA.id, draftId, 1)
      beforeA = await readState(actors.userA.id)
      beforeB = await readState(actors.userB.id)
    })

    async function expectNothingChanged() {
      expect(await readState(actors.userA.id)).toEqual(beforeA)
      expect(await readState(actors.userB.id)).toEqual(beforeB)
    }

    test('one byte over 2 MB', async () => {
      const answer = await sendPhoto(actors.userA.client, jpeg({ size: MAX_BYTES + 1 }), target())

      expect(answer).toEqual({ status: 413, body: { error: 'too_large' } })
      await expectNothingChanged()
    })

    test('one byte over 2 MB, sent without its length', async () => {
      const { apiUrl, publishableKey } = inject('stack')
      const response = await fetch(`${apiUrl}/functions/v1/raw-upload`, {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${await accessToken(actors.userA.client)}`,
          'Content-Type': 'image/jpeg',
          'X-Draft-Id': draftId,
          'X-Photo-Id': photoId,
        },
        // A stream has no declared length: the server must count the bytes.
        body: new Blob([jpeg({ size: MAX_BYTES + 1 })]).stream(),
        duplex: 'half',
      } as RequestInit)

      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 413,
        body: { error: 'too_large' },
      })
      await expectNothingChanged()
    })

    test.each<[string, Uint8Array, string]>([
      ['an empty body', new Uint8Array(0), 'image/jpeg'],
      ['text declared as JPEG', new TextEncoder().encode('not an image, only text'), 'image/jpeg'],
      ['a GIF', new Uint8Array([...ascii('GIF89a'), 1, 0, 1, 0, 0, 0, 0]), 'image/gif'],
      [
        'an SVG',
        new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        'image/svg+xml',
      ],
      [
        'a HEIC',
        new Uint8Array([0, 0, 0, 24, ...ascii('ftypheic'), 0, 0, 0, 0, ...ascii('mif1heic')]),
        'image/heic',
      ],
      ['a truncated PNG signature', new Uint8Array(PNG_SIGNATURE.slice(0, 7)), 'image/png'],
      ['a truncated JPEG signature', new Uint8Array([0xff, 0xd8]), 'image/jpeg'],
      ['a truncated WebP signature', new Uint8Array(ascii('RIFF\0\0\0\0WEB')), 'image/webp'],
      [
        'a RIFF file that is not WebP',
        new Uint8Array([...ascii('RIFF'), 4, 0, 0, 0, ...ascii('WAVEfmt ')]),
        'image/webp',
      ],
    ])('%s', async (_, bytes, declaredType) => {
      const answer = await sendPhoto(actors.userA.client, bytes, { ...target(), declaredType })

      expect(answer).toEqual({ status: 415, body: { error: 'unsupported_type' } })
      await expectNothingChanged()
    })

    test.each<[string, Uint8Array]>([
      ['a JPEG 1025 px wide', jpeg({ width: 1025, height: 10 })],
      ['a JPEG 1025 px high', jpeg({ width: 10, height: 1025 })],
      ['a PNG 1025 px wide', png({ width: 1025, height: 10 })],
      ['a PNG 1025 px high', png({ width: 10, height: 1025 })],
      ['a lossy WebP 1025 px wide', webp({ width: 1025, height: 10 })],
      ['an extended WebP 1025 px high', webp({ width: 10, height: 1025 }, [], true)],
      ['a lossless WebP 1025 px wide', webpLossless(1025, 10)],
      [
        'a JPEG with GPS in EXIF',
        jpeg({}, jpegSegment(0xe1, [...ascii('Exif\0\0'), ...EXIF_WITH_GPS])),
      ],
      [
        'a JPEG with XMP',
        jpeg({}, jpegSegment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/\0'), ...XMP])),
      ],
      ['a PNG with an eXIf chunk', png({}, pngChunk('eXIf', EXIF_WITH_GPS))],
      ['a PNG with XMP', png({}, pngChunk('iTXt', [...XMP_KEYWORD, 0, 0, 0, 0, 0, ...XMP]))],
      ['a WebP with an EXIF chunk', webp({}, riffChunk('EXIF', EXIF_WITH_GPS), true)],
      ['a WebP with an XMP chunk', webp({}, riffChunk('XMP ', XMP), true)],
      ['a PNG signature followed by no image header', new Uint8Array([...PNG_SIGNATURE, 1, 2, 3])],
      ['a JPEG signature followed by no frame', new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
      ['a WebP signature followed by no image', new Uint8Array(ascii('RIFF\x04\0\0\0WEBP'))],
    ])('%s', async (_, bytes) => {
      const answer = await sendPhoto(actors.userA.client, bytes, target())

      expect(answer).toEqual({ status: 422, body: { error: 'invalid_image' } })
      await expectNothingChanged()
    })

    test.each<[string, Target]>([
      ['no draft', { photoId: crypto.randomUUID() }],
      ['no photo', { draftId: crypto.randomUUID() }],
      ['a draft that is not a UUID', { draftId: 'draft-1', photoId: crypto.randomUUID() }],
      ['a photo that is a path', { draftId: crypto.randomUUID(), photoId: '../other' }],
      [
        'a draft in upper case',
        { draftId: crypto.randomUUID().toUpperCase(), photoId: crypto.randomUUID() },
      ],
    ])('%s', async (_, request) => {
      const answer = await sendPhoto(actors.userA.client, jpeg(), request)

      expect(answer).toEqual({ status: 400, body: { error: 'invalid_request' } })
      await expectNothingChanged()
    })

    test('a session of another account than the one that chose the file', async () => {
      const answer = await sendPhoto(actors.userB.client, jpeg(), {
        ...target(),
        owner: actors.userA.id,
      })

      expect(answer).toEqual({ status: 409, body: { error: 'wrong_user' } })
      await expectNothingChanged()
    })

    test('a visitor without a session', async () => {
      const answer = await sendPhoto(actors.anonymous, jpeg(), target())

      expect(answer).toEqual({ status: 401, body: { error: 'unauthorized' } })
      await expectNothingChanged()
    })

    test('a method other than POST', async () => {
      const { apiUrl, publishableKey } = inject('stack')
      const headers = {
        apikey: publishableKey,
        Authorization: `Bearer ${await accessToken(actors.userA.client)}`,
        'X-Draft-Id': draftId,
        'X-Photo-Id': photoId,
      }

      for (const method of ['GET', 'PUT', 'DELETE']) {
        const response = await fetch(`${apiUrl}/functions/v1/raw-upload`, {
          method,
          headers,
          ...(method === 'PUT' ? { body: jpeg() } : {}),
        })
        expect(response.status).toBe(405)
        expect(await response.json()).toEqual({ error: 'method_not_allowed' })
      }
      await expectNothingChanged()
    })
  })

  describe('a failure of Supabase', () => {
    const userId = crypto.randomUUID()
    const counts = { photoExists: false, draftPhotos: 0, recentUploads: 0 }
    const leak = (step: string) => async () => {
      throw new Error(`${step} failed for ${userId}/${draftId}/${photoId}`)
    }

    test.each<[string, Partial<Store>]>([
      ['while counting the uploads', { countUploads: leak('count') }],
      ['while saving the photo', { savePhoto: leak('save') }],
    ])('%s answers unexpected, and logs only the code', async (_, failing) => {
      const store: Store = {
        findUser: async () => userId,
        countUploads: async () => counts,
        savePhoto: async () => {},
        ...failing,
      }
      const request = new Request('https://functions.example.test/raw-upload', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-of-a',
          'X-Draft-Id': draftId,
          'X-Photo-Id': photoId,
        },
        body: jpeg(),
      })
      const logs = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')]
      logs.forEach((spy) => spy.mockImplementation(() => {}))

      try {
        const response = await handleUpload(request, store)

        expect(response.status).toBe(500)
        expect(await response.json()).toEqual({ error: 'unexpected' })
        const [error, log, warn] = logs.map((spy) => spy.mock.calls)
        expect(error).toEqual([[JSON.stringify({ error: 'unexpected', status: 500 })]])
        expect(log).toEqual([])
        expect(warn).toEqual([])
      } finally {
        logs.forEach((spy) => spy.mockRestore())
      }
    })
  })

  describe('caps', () => {
    test('a 7th photo in a draft is refused, a replaced one is not', async () => {
      const [first] = await seed(actors.userA.id, draftId, 6)
      const before = await readState(actors.userA.id)

      const seventh = await sendPhoto(actors.userA.client, jpeg(), target())
      expect(seventh).toEqual({ status: 409, body: { error: 'draft_full' } })
      expect(await readState(actors.userA.id)).toEqual(before)

      const existingPhoto = first?.split('/')[2] ?? ''
      const replaced = await sendPhoto(actors.userA.client, jpeg({ fill: 5 }), {
        draftId,
        photoId: existingPhoto,
      })
      expect(replaced.status).toBe(200)
      expect(await objectsOf(actors.userA.id)).toHaveLength(6)
      expect(await bytesAt(first ?? '')).toEqual(jpeg({ fill: 5 }))
    })

    test('the photos of another draft or user do not count', async () => {
      await seed(actors.userA.id, crypto.randomUUID(), 6)
      await seed(actors.userB.id, draftId, 6)

      const answer = await sendPhoto(actors.userA.client, jpeg(), target())

      expect(answer.status).toBe(200)
    })

    test('the 60th upload of the day is accepted, the 61st is refused', async () => {
      // 59 photos in 10 drafts of up to 6.
      for (let index = 0; index < 10; index++) {
        await seed(actors.userA.id, crypto.randomUUID(), index < 9 ? 6 : 5)
      }

      const sixtieth = await sendPhoto(actors.userA.client, jpeg(), target())
      expect(sixtieth.status).toBe(200)
      const before = await readState(actors.userA.id)

      const sixtyFirst = await sendPhoto(actors.userA.client, jpeg(), {
        draftId: crypto.randomUUID(),
        photoId: crypto.randomUUID(),
      })
      expect(sixtyFirst).toEqual({ status: 429, body: { error: 'quota_exceeded' } })
      expect(await readState(actors.userA.id)).toEqual(before)

      // A retry of a stored photo is still accepted.
      const retry = await sendPhoto(actors.userA.client, jpeg({ fill: 6 }), target())
      expect(retry.status).toBe(200)
    })

    test('uploads older than 24 hours do not count', async () => {
      for (let index = 0; index < 10; index++) {
        await seed(actors.userA.id, crypto.randomUUID(), 6)
      }
      await db.query(
        `update storage.objects set created_at = now() - interval '25 hours'
        where bucket_id = $1 and (storage.foldername(name))[1] = $2`,
        [BUCKET, actors.userA.id],
      )

      const answer = await sendPhoto(actors.userA.client, jpeg(), target())

      expect(answer.status).toBe(200)
    })
  })

  test('the preflight of the browser is answered', async () => {
    const { apiUrl } = inject('stack')
    const response = await fetch(`${apiUrl}/functions/v1/raw-upload`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.test',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'authorization, apikey, content-type, x-client-info, x-garage-owner, x-draft-id, x-photo-id',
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
      'x-draft-id',
      'x-photo-id',
    ]) {
      expect(allowed).toContain(header)
    }
  })
})

describe('access through the Storage API', () => {
  const draftId = crypto.randomUUID()
  let pathA: string
  let pathB: string
  let beforeA: Awaited<ReturnType<typeof readState>>
  let beforeB: Awaited<ReturnType<typeof readState>>

  beforeEach(async () => {
    await clear(actors.userA.id, actors.userB.id)
    ;[pathA = ''] = await seed(actors.userA.id, draftId, 1)
    ;[pathB = ''] = await seed(actors.userB.id, draftId, 1)
    beforeA = await readState(actors.userA.id)
    beforeB = await readState(actors.userB.id)
  })

  async function expectNothingChanged() {
    expect(await readState(actors.userA.id)).toEqual(beforeA)
    expect(await readState(actors.userB.id)).toEqual(beforeB)
  }

  const bucketOf = (client: SupabaseClient) => client.storage.from(BUCKET)
  const fileName = (path: string) => path.split('/')[2]

  test('A signs their photo for 60 seconds, and the URL gives the bytes', async () => {
    const { data, error } = await bucketOf(actors.userA.client).createSignedUrl(pathA, 60)

    expect(error).toBeNull()
    const response = await fetch(data?.signedUrl ?? '')
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png())
    const token = new URL(data?.signedUrl ?? '').searchParams.get('token') ?? ''
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      iat: number
      exp: number
    }
    expect(claims.exp - claims.iat).toBe(60)
  })

  test('A lists and downloads their own folder', async () => {
    const bucket = bucketOf(actors.userA.client)
    const root = await bucket.list(actors.userA.id)
    const draft = await bucket.list(`${actors.userA.id}/${draftId}`)
    const download = await bucket.download(pathA)

    expect(root.data?.map((entry) => entry.name)).toEqual([draftId])
    expect(draft.data?.map((entry) => entry.name)).toEqual([fileName(pathA)])
    expect(new Uint8Array((await download.data?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(
      png(),
    )
  })

  test('A deletes their own photo', async () => {
    const removal = await bucketOf(actors.userA.client).remove([pathA])

    expect(removal.error).toBeNull()
    expect(removal.data?.map((entry) => entry.name)).toEqual([pathA])
    expect(await objectsOf(actors.userA.id)).toEqual([])
    expect(await readState(actors.userB.id)).toEqual(beforeB)
  })

  test('A cannot write through the Storage API, even in their own folder', async () => {
    const bucket = bucketOf(actors.userA.client)
    const otherA = pathOf(actors.userA.id, draftId, crypto.randomUUID())

    const answers = [
      await bucket.upload(otherA, png(), { contentType: 'image/png' }),
      await bucket.upload(pathA, png({ fill: 9 }), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathA, png({ fill: 9 }), { contentType: 'image/png' }),
      await bucket.move(pathA, otherA),
      await bucket.copy(pathA, otherA),
    ]

    expect(answers.map(({ error }) => error !== null)).toEqual(answers.map(() => true))
    await expectNothingChanged()
  })

  test('A can do nothing on the folder of B', async () => {
    const bucket = bucketOf(actors.userA.client)
    const otherB = pathOf(actors.userB.id, draftId, crypto.randomUUID())
    const otherA = pathOf(actors.userA.id, draftId, crypto.randomUUID())

    const sign = await bucket.createSignedUrl(pathB, 60)
    const signMany = await bucket.createSignedUrls([pathB], 60)
    const download = await bucket.download(pathB)
    const list = await bucket.list(actors.userB.id)
    const listDraft = await bucket.list(`${actors.userB.id}/${draftId}`)
    const listRoot = await bucket.list()
    const writes = [
      await bucket.upload(otherB, png(), { contentType: 'image/png' }),
      await bucket.upload(pathB, png({ fill: 9 }), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathB, png({ fill: 9 }), { contentType: 'image/png' }),
      await bucket.copy(pathB, otherA),
      await bucket.copy(pathA, otherB),
      await bucket.move(pathB, otherA),
    ]
    const removal = await bucket.remove([pathB])

    expect(sign.data).toBeNull()
    expect(sign.error).not.toBeNull()
    expect(signMany.data?.some((entry) => entry.signedUrl)).not.toBe(true)
    expect(download.data).toBeNull()
    expect(download.error).not.toBeNull()
    expect(list.data ?? []).toEqual([])
    expect(listDraft.data ?? []).toEqual([])
    expect((listRoot.data ?? []).map((entry) => entry.name)).not.toContain(actors.userB.id)
    expect(writes.map(({ error }) => error !== null)).toEqual(writes.map(() => true))
    expect(removal.data ?? []).toEqual([])
    await expectNothingChanged()
  })

  test('a refused read looks the same whether the object exists or not', async () => {
    const bucket = bucketOf(actors.userA.client)
    const missing = pathOf(actors.userB.id, draftId, crypto.randomUUID())
    const answer = async (path: string) => {
      const sign = await bucket.createSignedUrl(path, 60)
      const download = await bucket.download(path)
      return {
        sign: { data: sign.data, message: sign.error?.message },
        download: { data: download.data, message: download.error?.message },
      }
    }

    expect(await answer(pathB)).toEqual(await answer(missing))
  })

  test('the visitor can do nothing on the bucket', async () => {
    const bucket = bucketOf(actors.anonymous)
    const otherB = pathOf(actors.userB.id, draftId, crypto.randomUUID())

    const reads = [await bucket.createSignedUrl(pathB, 60), await bucket.download(pathB)]
    const list = await bucket.list(actors.userB.id)
    const listRoot = await bucket.list()
    const writes = [
      await bucket.upload(otherB, png(), { contentType: 'image/png' }),
      await bucket.upload(pathB, png({ fill: 9 }), { contentType: 'image/png', upsert: true }),
      await bucket.update(pathB, png({ fill: 9 }), { contentType: 'image/png' }),
      await bucket.copy(pathB, otherB),
      await bucket.move(pathB, otherB),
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
