// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'

import { ProviderError, type Decor } from '../runner.ts'
import { decorParameters } from './decors.ts'
import { createPhotoroomImage, PHOTOROOM_ENDPOINT } from './photoroom.ts'

const KEY = 'sk_pr_test_key'
const DECORS: Decor[] = ['modern_showroom', 'bright_studio', 'clean_outdoor']
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 7, 7, 7, 0xff, 0xd9])

type FetchArgs = [url: string, init?: RequestInit]

function fakeFetch(answer: (signal?: AbortSignal | null) => Promise<Response>) {
  const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>((_, init) =>
    answer(init?.signal),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const jpegAnswer = () =>
  Promise.resolve(new Response(JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }))

const input = (decor: Decor, signal = AbortSignal.timeout(5000)) => ({
  image: PHOTO,
  decor,
  maskPlate: false,
  garage: { name: 'Garage du Test' },
  signal,
})

/** The text fields of the request, and the bytes of its photo. */
async function sent(init: RequestInit | undefined) {
  const form = init?.body
  expect(form).toBeInstanceOf(FormData)
  const fields: Record<string, string> = {}
  let photo: Uint8Array | null = null
  for (const [name, value] of (form as FormData).entries()) {
    if (typeof value === 'string') fields[name] = value
    else if (name === 'imageFile') photo = new Uint8Array(await value.arrayBuffer())
    else throw new Error(`unexpected file ${name}`)
  }
  return { fields, photo }
}

async function codeOf(call: Promise<unknown>): Promise<ProviderError> {
  const error = await call.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ProviderError)
  return error as ProviderError
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the request of each decor', () => {
  test.each(DECORS)(
    '%s: one request with the photo and the fixed parameters, a JPEG back',
    async (decor) => {
      const fetchMock = fakeFetch(jpegAnswer)

      const result = await createPhotoroomImage(KEY).process(input(decor))

      expect(result.image).toEqual(JPEG)
      expect(result.usage).toEqual({ photoroom_calls: 1 })
      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, init] = fetchMock.mock.calls[0] ?? []
      expect(url).toBe(PHOTOROOM_ENDPOINT)
      expect(init?.method).toBe('POST')
      expect(new Headers(init?.headers).get('x-api-key')).toBe(KEY)
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      const { fields, photo } = await sent(init)
      expect(photo).toEqual(PHOTO)
      expect(fields).toEqual(decorParameters(decor))
    },
  )

  test.each(DECORS)(
    '%s: a background by prompt with a fixed seed, a soft ground shadow, a JPEG export',
    (decor) => {
      const parameters = decorParameters(decor)

      expect(parameters['background.prompt']).toMatch(/\w/)
      expect(parameters['background.seed']).toMatch(/^[1-9]\d*$/)
      expect(parameters['shadow.mode']).toBe('ai.auto-with-overrides')
      expect(Number(parameters['shadow.softnessOverride'])).toBeGreaterThanOrEqual(0.5)
      expect(parameters['shadow.subjectPoseOverride']).toBe('upright')
      expect(parameters['export.format']).toBe('jpeg')
      // Nothing that redraws or relights the car.
      for (const name of Object.keys(parameters)) {
        expect(name).not.toMatch(/^(lighting|beautify|editWithAI|upscale|expand|uncrop)\./)
      }
    },
  )

  test('each decor has its own parameters', () => {
    const sets = DECORS.map((decor) => JSON.stringify(decorParameters(decor)))
    expect(new Set(sets).size).toBe(DECORS.length)
    const prompts = DECORS.map((decor) => decorParameters(decor)['background.prompt'])
    expect(new Set(prompts).size).toBe(DECORS.length)
  })

  test('the same decor sends the same parameters for every photo of a pack', async () => {
    const fetchMock = fakeFetch(jpegAnswer)
    const photoroom = createPhotoroomImage(KEY)

    await photoroom.process(input('clean_outdoor'))
    await photoroom.process({ ...input('clean_outdoor'), image: JPEG })

    const [first, second] = await Promise.all(
      fetchMock.mock.calls.map(([, init]) => sent(init).then(({ fields }) => fields)),
    )
    expect(first).toEqual(second)
  })

  test('sends only the photo and the decor: no garage, logo, note or user', async () => {
    const fetchMock = fakeFetch(jpegAnswer)

    await createPhotoroomImage(KEY).process(input('bright_studio'))

    const [url, init] = fetchMock.mock.calls[0] ?? []
    const { fields } = await sent(init)
    const text = `${url} ${JSON.stringify(fields)} ${JSON.stringify([...new Headers(init?.headers)])}`
    expect(text).not.toContain('Garage du Test')
    for (const name of Object.keys(fields)) {
      expect(name).not.toMatch(/name|logo|note|user|text/i)
    }
    const form = init?.body as FormData
    const file = form.get('imageFile') as File
    expect(file.name).toBe('photo.jpg')
  })
})

describe('the answers refused', () => {
  test('a body that is not an image', async () => {
    fakeFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ result: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const error = await codeOf(createPhotoroomImage(KEY).process(input('modern_showroom')))

    expect(error.code).toBe('provider_error')
  })

  test('an image that is not a JPEG', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
    fakeFetch(() =>
      Promise.resolve(new Response(png, { headers: { 'Content-Type': 'image/png' } })),
    )

    const error = await codeOf(createPhotoroomImage(KEY).process(input('modern_showroom')))

    expect(error.code).toBe('provider_error')
  })

  test.each([400, 402, 429, 500, 503])(
    'status %i: a provider error that never repeats the body of the answer',
    async (status) => {
      const echo = `Bad Request: ${JSON.stringify({ garage: 'Garage du Test', note: 'Appelez Jean' })}`
      fakeFetch(() => Promise.resolve(new Response(echo, { status })))
      const logs = [
        vi.spyOn(console, 'error').mockImplementation(() => {}),
        vi.spyOn(console, 'log').mockImplementation(() => {}),
        vi.spyOn(console, 'warn').mockImplementation(() => {}),
      ]

      const error = await codeOf(createPhotoroomImage(KEY).process(input('bright_studio')))

      expect(error.code).toBe('provider_error')
      const logged = logs.flatMap((spy) => spy.mock.calls.map((call) => call.join(' '))).join('\n')
      for (const text of [error.message, String(error.stack), logged]) {
        expect(text).not.toContain('Garage du Test')
        expect(text).not.toContain('Jean')
        expect(text).not.toContain(KEY)
      }
    },
  )

  test('a network failure', async () => {
    fakeFetch(() => Promise.reject(new TypeError(`fetch failed ${KEY}`)))

    const error = await codeOf(createPhotoroomImage(KEY).process(input('clean_outdoor')))

    expect(error.code).toBe('provider_error')
    expect(error.message).not.toContain(KEY)
  })

  test('a timeout aborts the request and throws a provider error', async () => {
    const fetchMock = fakeFetch(
      (signal) =>
        new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason))
        }),
    )

    const error = await codeOf(
      createPhotoroomImage(KEY).process(input('clean_outdoor', AbortSignal.timeout(50))),
    )

    expect(error.code).toBe('provider_error')
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })
})
