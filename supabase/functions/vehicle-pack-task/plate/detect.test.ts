// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createOpenAiDetector, parseDetection, simulatedDetector } from './detect.ts'

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 7, 7, 7, 0xff, 0xd9])

afterEach(() => {
  vi.unstubAllGlobals()
})

function answer(output: unknown, status = 200) {
  const body = {
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
    usage: { input_tokens: 120, output_tokens: 15 },
  }
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    status === 200 ? Response.json(body) : new Response('echo of the photo', { status }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('the detection answer', () => {
  test('a list of boxes inside the image is kept', () => {
    const plates = [
      { x: 0.1, y: 0.7, width: 0.2, height: 0.05 },
      { x: 0, y: 0, width: 1, height: 1 },
    ]
    expect(parseDetection({ plates })).toEqual(plates)
    expect(parseDetection({ plates: [] })).toEqual([])
  })

  test.each([
    ['no list', {}],
    ['not a list', { plates: 'none' }],
    ['a value above 1', { plates: [{ x: 0.5, y: 0.5, width: 1.2, height: 0.1 }] }],
    ['a negative value', { plates: [{ x: -0.1, y: 0.5, width: 0.2, height: 0.1 }] }],
    ['a missing value', { plates: [{ x: 0.1, y: 0.5, width: 0.2 }] }],
    ['a text value', { plates: [{ x: '0.1', y: 0.5, width: 0.2, height: 0.1 }] }],
    ['not an object', null],
  ])('%s is refused', (_, output) => {
    expect(parseDetection(output)).toBeNull()
  })
})

describe('the OpenAI detector', () => {
  test('sends the photo inline with a strict schema, and returns the boxes and the usage', async () => {
    const plates = [{ x: 0.3, y: 0.8, width: 0.25, height: 0.06 }]
    const fetchMock = answer({ plates })

    const result = await createOpenAiDetector('sk-test').detect(
      PHOTO,
      'image/jpeg',
      AbortSignal.timeout(5000),
    )

    expect(result).toEqual({
      plates,
      usage: { openai_calls: 1, openai_input_tokens: 120, openai_output_tokens: 15 },
    })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      store: boolean
      text: { format: { type: string; strict: boolean } }
      input: { content: { type: string; image_url?: string }[] }[]
    }
    expect(body.store).toBe(false)
    expect(body.text.format).toMatchObject({ type: 'json_schema', strict: true })
    const image = body.input[0]?.content.find(({ type }) => type === 'input_image')
    expect(image?.image_url).toMatch(/^data:image\/jpeg;base64,/)
  })

  test('an answer outside the contract is a provider error', async () => {
    answer({ plates: [{ x: 2, y: 0, width: 0.1, height: 0.1 }] })

    await expect(
      createOpenAiDetector('sk-test').detect(PHOTO, 'image/jpeg', AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: 'provider_error' })
  })

  test('an error status is a provider error, without the body', async () => {
    answer({}, 500)

    const call = createOpenAiDetector('sk-test').detect(
      PHOTO,
      'image/jpeg',
      AbortSignal.timeout(5000),
    )
    await expect(call).rejects.toMatchObject({ code: 'provider_error' })
    await expect(call).rejects.not.toMatchObject({ message: expect.stringContaining('echo') })
  })
})

describe('the simulated detector', () => {
  test('finds one plate at the bottom center, 30% by 8%', async () => {
    const result = await simulatedDetector('Première main.').detect(
      PHOTO,
      'image/jpeg',
      AbortSignal.timeout(5000),
    )

    expect(result.plates).toHaveLength(1)
    const [plate] = result.plates
    expect(plate?.width).toBeCloseTo(0.3)
    expect(plate?.height).toBeCloseTo(0.08)
    expect((plate?.x ?? 0) + (plate?.width ?? 0) / 2).toBeCloseTo(0.5)
    expect((plate?.y ?? 0) + (plate?.height ?? 0)).toBeGreaterThan(0.8)
    expect((plate?.y ?? 0) + (plate?.height ?? 0)).toBeLessThanOrEqual(1)
  })

  test('finds none with [simulate:no-plate]', async () => {
    const result = await simulatedDetector('[simulate:no-plate]').detect(
      PHOTO,
      'image/jpeg',
      AbortSignal.timeout(5000),
    )

    expect(result.plates).toEqual([])
  })
})
