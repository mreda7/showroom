// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'

import { structuredOutput } from './openai.ts'

const REQUEST = {
  apiKey: 'sk-test',
  model: 'gpt-test',
  instructions: 'Answer.',
  content: [{ type: 'input_text', text: '{}' }],
  name: 'answer',
  schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('one structured-output call', () => {
  test('reads the output and the token counts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":1}' }] }],
              usage: { input_tokens: 10, output_tokens: 4 },
            }),
          ),
      ),
    )

    await expect(
      structuredOutput({ ...REQUEST, signal: AbortSignal.timeout(4000) }),
    ).resolves.toEqual({ output: { a: 1 }, usage: { input_tokens: 10, output_tokens: 4 } })
  })

  test('stops at its timeout, even with a longer signal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      ),
    )
    const started = Date.now()

    await expect(
      structuredOutput({ ...REQUEST, signal: AbortSignal.timeout(10_000), timeoutMs: 50 }),
    ).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  test('an answer without text throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ output: [] }))),
    )

    await expect(
      structuredOutput({ ...REQUEST, signal: AbortSignal.timeout(4000) }),
    ).rejects.toThrow('openai_no_text')
  })
})
