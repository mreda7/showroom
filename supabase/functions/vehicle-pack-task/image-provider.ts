// Turns one photo into a showroom photo: Photoroom (image/photoroom.ts), or the simulated provider of
// the local stack and the tests. Plate masking comes with BON-245: until then, a photo whose plate must
// be masked is refused before Photoroom, so that no unmasked plate is delivered.

import { createPhotoroomImage } from './image/photoroom.ts'
import { ProviderError, type Decor, type Usage } from './runner.ts'

export interface ImageInput {
  image: Uint8Array
  decor: Decor
  maskPlate: boolean
  garage: { name: string | null }
  /** Aborted at the deadline of the task. */
  signal: AbortSignal
}

export interface ImageProcessor {
  /** A JPEG that passed every check of the photo, masking included. */
  process(input: ImageInput): Promise<{ image: Uint8Array; usage: Usage }>
}

/** What the simulated providers read: the notes of the vehicle hold the `[simulate:…]` markers. */
export interface SimulationContext {
  notes: string | null
  position: number | null
}

const FAIL = '[simulate:photo-fail]'
const FAIL_ONCE = '[simulate:photo-fail-once]'

/** Returns its input. The markers make the first photo fail always, or on its first attempt only. */
export function simulatedImage({ notes, position }: SimulationContext): ImageProcessor {
  let calls = 0
  return {
    async process({ image }) {
      calls += 1
      const first = position === 0
      if (first && notes?.includes(FAIL)) throw new ProviderError('simulated_failure')
      if (first && calls === 1 && notes?.includes(FAIL_ONCE)) {
        throw new ProviderError('simulated_failure')
      }
      return { image, usage: {} }
    },
  }
}

const unavailable: ImageProcessor = {
  process: () => Promise.reject(new ProviderError('not_configured')),
}

/** Photoroom on the photos without masking; BON-245 adds the masking before it. */
function withoutMasking(photoroom: ImageProcessor): ImageProcessor {
  return {
    process: (input) =>
      input.maskPlate
        ? Promise.reject(new ProviderError('masking_unavailable'))
        : photoroom.process(input),
  }
}

/**
 * `IMAGE_PROVIDER=simulated` is set on the local stack only; unset means Photoroom, and not configured
 * when its key is missing.
 */
export function chooseImageProcessor(
  get: (name: string) => string | undefined,
  context: SimulationContext,
): ImageProcessor {
  if (get('IMAGE_PROVIDER') === 'simulated') return simulatedImage(context)
  const key = get('PHOTOROOM_API_KEY')
  return key ? withoutMasking(createPhotoroomImage(key)) : unavailable
}
