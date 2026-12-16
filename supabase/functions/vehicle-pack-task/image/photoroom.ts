// The Photoroom adapter, through the Image Editing API v2:
// https://docs.photoroom.com/getting-started/api-reference-openapi (checked 2026-12-16).
// Photoroom receives only the photo and the fixed parameters of its decor: no name, logo, note or user.
// The API has no storage or retention option to turn off; per https://www.photoroom.com/legal/privacy
// (checked 2026-12-16), images processed through the API are not used to train its models.

import { detectType } from '../../_shared/image.ts'
import type { ImageProcessor } from '../image-provider.ts'
import { ProviderError } from '../runner.ts'
import { decorParameters } from './decors.ts'

export const PHOTOROOM_ENDPOINT = 'https://image-api.photoroom.com/v2/edit'

/** Pinned models, so that a new default model does not change the packs. */
const MODELS = {
  'pr-ai-background-model-version': 'background-studio-beta-2025-03-17',
  'pr-ai-shadows-model-version': '2026-04-15',
}

/** One call, so that the retry still fits within the deadline of the task. */
const TIMEOUT_MS = 60_000

/** Any failure is `provider_error`, with the cause as a short code: never the body of the answer. */
const failure = (cause: string) => new ProviderError('provider_error', `photoroom_${cause}`)

export function createPhotoroomImage(apiKey: string): ImageProcessor {
  return {
    async process({ image, decor, signal }) {
      const form = new FormData()
      form.append('imageFile', new Blob([image], { type: 'image/jpeg' }), 'photo.jpg')
      for (const [name, value] of Object.entries(decorParameters(decor))) form.append(name, value)

      let response: Response
      let bytes: Uint8Array
      try {
        response = await fetch(PHOTOROOM_ENDPOINT, {
          method: 'POST',
          // The key goes in this header only.
          headers: { 'x-api-key': apiKey, ...MODELS },
          body: form,
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        })
        // The body of an error may repeat the request: it is never read.
        if (!response.ok) {
          await response.body?.cancel()
          throw failure(`status_${response.status}`)
        }
        bytes = new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        if (error instanceof ProviderError) throw error
        throw failure(signal.aborted ? 'aborted' : 'request_failed')
      }

      if (detectType(bytes, ['image/jpeg']) === null) throw failure('not_jpeg')
      return { image: bytes, usage: { photoroom_calls: 1 } }
    },
  }
}
