// Turns one photo into a showroom photo. The real provider comes with BON-244 and masking with BON-245:
// until then, only the simulated provider of the local stack and the tests works.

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

/** `IMAGE_PROVIDER=simulated` is set on the local stack only; unset means the real provider. */
export function chooseImageProcessor(
  get: (name: string) => string | undefined,
  context: SimulationContext,
): ImageProcessor {
  return get('IMAGE_PROVIDER') === 'simulated' ? simulatedImage(context) : unavailable
}
