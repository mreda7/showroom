// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createOpenAiChecker, parseCheck, simulatedChecker } from './verify.ts'

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 7, 7, 7, 0xff, 0xd9])

afterEach(() => {
  vi.unstubAllGlobals()
})

function answer(output: unknown, status = 200) {
  const body = {
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
    usage: { input_tokens: 90, output_tokens: 5 },
  }
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    status === 200 ? Response.json(body) : new Response('busy', { status }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('the check answer', () => {
  test('a boolean is kept', () => {
    expect(parseCheck({ readable_plate: true })).toBe(true)
    expect(parseCheck({ readable_plate: false })).toBe(false)
  })

  test.each([
    ['no field', {}],
    ['a text', { readable_plate: 'no' }],
    ['not an object', null],
  ])('%s is refused', (_, output) => {
    expect(parseCheck(output)).toBeNull()
  })
})

describe('the OpenAI check', () => {
  test('sends the final JPEG inline and returns the answer and the usage', async () => {
    const fetchMock = answer({ readable_plate: false })

    const result = await createOpenAiChecker('sk-test').check(PHOTO, AbortSignal.timeout(5000))

    expect(result).toEqual({
      readable: false,
      usage: { openai_calls: 1, openai_input_tokens: 90, openai_output_tokens: 5 },
    })
    const body = String(fetchMock.mock.calls[0]?.[1]?.body)
    expect(body).toContain('data:image/jpeg;base64,')
    expect(body).toContain('"strict":true')
  })

  test('an answer outside the contract or an error status is a provider error', async () => {
    answer({ readable: 'maybe' })
    await expect(
      createOpenAiChecker('sk-test').check(PHOTO, AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: 'provider_error' })

    answer({}, 503)
    await expect(
      createOpenAiChecker('sk-test').check(PHOTO, AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: 'provider_error' })
  })
})

describe('the simulated check', () => {
  test('finds no readable plate, unless [simulate:plate-unmasked]', async () => {
    const signal = AbortSignal.timeout(5000)

    expect((await simulatedChecker('Première main.').check(PHOTO, signal)).readable).toBe(false)
    expect(
      (await simulatedChecker('[simulate:plate-unmasked]').check(PHOTO, signal)).readable,
    ).toBe(true)
  })
})
