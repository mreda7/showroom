// The OpenAI model of the listing: text only, no photo. The call is in _shared/openai.ts.

import { structuredOutput } from '../../_shared/openai.ts'
import type { ListingModel } from '../listing-provider.ts'
import { ProviderError } from '../runner.ts'
import { LISTING_SCHEMA } from './prompt.ts'

/**
 * A small model with structured outputs: https://platform.openai.com/docs/models/gpt-5-mini
 * (checked 2026-12-15). The same model as the pre-fill, so one provider account and one price.
 */
export const LISTING_MODEL = 'gpt-5-mini'

/** Under half of the 140 s of a task, so that the second attempt has time. */
const TIMEOUT_MS = 60_000

export function createOpenAiListing(apiKey: string): ListingModel {
  return {
    async draft({ system, user }, signal) {
      try {
        const { output, usage } = await structuredOutput({
          apiKey,
          model: LISTING_MODEL,
          instructions: system,
          content: [{ type: 'input_text', text: user }],
          name: 'listing',
          schema: LISTING_SCHEMA,
          signal,
          timeoutMs: TIMEOUT_MS,
        })
        return {
          output,
          usage: {
            openai_calls: 1,
            openai_input_tokens: usage.input_tokens,
            openai_output_tokens: usage.output_tokens,
          },
        }
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'openai_invalid_json') throw new ProviderError('invalid_listing')
        throw new ProviderError(code.startsWith('openai_') ? code : 'provider_error')
      }
    },
  }
}
