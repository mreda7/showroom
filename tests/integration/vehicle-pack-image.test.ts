import { afterEach, describe, expect, test, vi } from 'vitest'

import { chooseImageProcessor } from '../../supabase/functions/vehicle-pack-task/image-provider.ts'
import { PHOTOROOM_ENDPOINT } from '../../supabase/functions/vehicle-pack-task/image/photoroom.ts'
import {
  ProviderError,
  runTask,
  type Deps,
  type Result,
  type Task,
} from '../../supabase/functions/vehicle-pack-task/runner.ts'

const KEY = 'sk_pr_test_key'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 7, 7, 7, 0xff, 0xd9])

const TASK: Task = {
  id: crypto.randomUUID(),
  vehicleId: crypto.randomUUID(),
  owner: crypto.randomUUID(),
  kind: 'photo',
  position: 2,
  sourcePath: 'owner/draft/photo-of-the-test',
  title: 'Peugeot 308',
  specs: {
    year: 2019,
    mileage: 85000,
    fuel_gearbox: 'Diesel',
    price: 12900,
    notes: 'Appelez Jean',
  },
  preset: 'modern_showroom',
  maskPlate: false,
  garageName: 'Garage du Test',
  garagePhone: null,
  bodyStyle: null,
  color: null,
}

/** The environment of a hosted project: no IMAGE_PROVIDER, the Photoroom key. */
const hosted = (name: string) => (name === 'PHOTOROOM_API_KEY' ? KEY : undefined)
const context = { notes: TASK.specs.notes, position: TASK.position }

function fakeFetch(...answers: (() => Response)[]) {
  let call = 0
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
    const answer = answers[Math.min(call, answers.length - 1)]
    call += 1
    if (!answer) throw new Error('no answer')
    return answer()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const jpeg = () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } })

function spyLogs() {
  const spies = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')]
  spies.forEach((spy) => spy.mockImplementation(() => {}))
  return () => spies.flatMap((spy) => spy.mock.calls.map((call) => call.join(' ')))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the choice of the image provider', () => {
  test('unset and the Photoroom key: one Photoroom request, a JPEG and its usage', async () => {
    const fetchMock = fakeFetch(jpeg)

    const result = await chooseImageProcessor(hosted, context).process({
      image: PHOTO,
      decor: 'bright_studio',
      maskPlate: false,
      garage: { name: 'Garage du Test' },
      signal: AbortSignal.timeout(5000),
    })

    expect(result).toEqual({ image: JPEG, usage: { photoroom_calls: 1 } })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[0]).toBe(PHOTOROOM_ENDPOINT)
  })

  test('simulated: never reads the Photoroom key and never calls it', async () => {
    const fetchMock = fakeFetch(jpeg)
    const get = vi.fn((name: string) => (name === 'IMAGE_PROVIDER' ? 'simulated' : KEY))

    const result = await chooseImageProcessor(get, context).process({
      image: PHOTO,
      decor: 'bright_studio',
      maskPlate: false,
      garage: { name: null },
      signal: AbortSignal.timeout(5000),
    })

    expect(result.image).toEqual(PHOTO)
    expect(get.mock.calls.map(([name]) => name)).not.toContain('PHOTOROOM_API_KEY')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('without the key: not configured, and no call', async () => {
    const fetchMock = fakeFetch(jpeg)

    for (const get of [
      () => undefined,
      (name: string) => (name === 'PHOTOROOM_API_KEY' ? '' : undefined),
    ]) {
      const call = chooseImageProcessor(get, context).process({
        image: PHOTO,
        decor: 'bright_studio',
        maskPlate: false,
        garage: { name: null },
        signal: AbortSignal.timeout(5000),
      })
      await expect(call).rejects.toBeInstanceOf(ProviderError)
      await expect(call).rejects.toMatchObject({ code: 'not_configured' })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('masking on, until masking ships: refused before Photoroom, so no unmasked plate leaves', async () => {
    const fetchMock = fakeFetch(jpeg)

    const call = chooseImageProcessor(hosted, context).process({
      image: PHOTO,
      decor: 'bright_studio',
      maskPlate: true,
      garage: { name: 'Garage du Test' },
      signal: AbortSignal.timeout(5000),
    })

    await expect(call).rejects.toMatchObject({ code: 'masking_unavailable' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('the runner with the Photoroom adapter', () => {
  function deps() {
    const uploads: { path: string; image: Uint8Array }[] = []
    const completed: Result[] = []
    const value: Deps = {
      store: {
        claim: async () => TASK,
        download: async () => PHOTO,
        upload: async (path, image) => {
          uploads.push({ path, image })
        },
        remove: async () => {},
        removeOutputs: async () => {},
        complete: async (_, result) => {
          completed.push(result)
          return result.succeeded ? 'waiting' : 'failed'
        },
      },
      providers: (task) => ({
        image: chooseImageProcessor(hosted, { notes: task.specs.notes, position: task.position }),
        listing: { write: () => Promise.reject(new Error('unused')) },
      }),
    }
    return { deps: value, uploads, completed }
  }

  test('a provider error is retried once, then the JPEG goes to the outputs of the vehicle', async () => {
    const fetchMock = fakeFetch(() => new Response('busy', { status: 503 }), jpeg)
    const { deps: value, uploads, completed } = deps()
    spyLogs()

    expect(await runTask(TASK, value, Date.now() + 10_000)).toBe('waiting')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(uploads).toEqual([{ path: `${TASK.owner}/${TASK.vehicleId}/2.jpg`, image: JPEG }])
    expect(completed).toEqual([
      expect.objectContaining({
        succeeded: true,
        outputPath: `${TASK.owner}/${TASK.vehicleId}/2.jpg`,
        usage: { photoroom_calls: 1 },
        attempts: 2,
      }),
    ])
  })

  test('two provider errors fail the photo; the logs hold neither the answer nor the key', async () => {
    const echo = `Bad Request: ${JSON.stringify({ ...TASK, key: KEY })}`
    const fetchMock = fakeFetch(() => new Response(echo, { status: 400 }))
    const { deps: value, uploads, completed } = deps()
    const lines = spyLogs()

    expect(await runTask(TASK, value, Date.now() + 10_000)).toBe('failed')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(uploads).toEqual([])
    expect(completed).toEqual([expect.objectContaining({ succeeded: false, attempts: 2 })])
    const logged = lines().join('\n')
    expect(logged).toContain('provider_error')
    for (const secret of ['Bad Request', KEY, 'Jean', 'Garage du Test', TASK.owner]) {
      expect(logged).not.toContain(secret)
    }
  })

  test('an answer that is not an image fails the attempt', async () => {
    fakeFetch(
      () => new Response('{"error":"oops"}', { headers: { 'Content-Type': 'application/json' } }),
    )
    const { deps: value, uploads, completed } = deps()
    spyLogs()

    expect(await runTask(TASK, value, Date.now() + 10_000)).toBe('failed')

    expect(uploads).toEqual([])
    expect(completed).toEqual([expect.objectContaining({ succeeded: false, attempts: 2 })])
  })
})
