// Turns one photo into a showroom photo: Photoroom (image/photoroom.ts), or the simulated provider of
// the local stack and the tests. With masking on, the plates are covered before Photoroom (plate/), and
// the final image is checked: a photo whose plate stays readable fails, so that no unmasked plate is
// delivered.

import { detectType } from '../_shared/image.ts'
import { createPhotoroomImage } from './image/photoroom.ts'
import { createOpenAiDetector, simulatedDetector, type Detector } from './plate/detect.ts'
import { maskPlates } from './plate/overlay.ts'
import { createOpenAiChecker, simulatedChecker, type Checker } from './plate/verify.ts'
import { ProviderError, type Decor, type Usage } from './runner.ts'

export interface ImageInput {
  image: Uint8Array
  decor: Decor
  maskPlate: boolean
  /** Drawn on the plates in code, never sent to a provider. No logo: the name is drawn. */
  garage: { name: string | null; logo?: Uint8Array | null }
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

/** The vision model that finds the plates, then checks the final image. */
export interface PlateVision {
  detector: Detector
  checker: Checker
}

function addUsage(...usages: Usage[]): Usage {
  const total: Usage = {}
  for (const usage of usages) {
    for (const [name, value] of Object.entries(usage)) total[name] = (total[name] ?? 0) + value
  }
  return total
}

/**
 * With masking on: detect on the original, draw over each plate, send the result to `processor`, then
 * check its output. Without the vision model, masking is refused before any call.
 */
export function withMasking(processor: ImageProcessor, vision: PlateVision | null): ImageProcessor {
  return {
    async process(input) {
      if (!input.maskPlate) return processor.process(input)
      if (!vision) throw new ProviderError('masking_unavailable')
      const type = detectType(input.image, ['image/jpeg', 'image/png'])
      if (!type) throw new ProviderError('unsupported_image')

      const found = await vision.detector.detect(input.image, type, input.signal)
      const brand = { name: input.garage.name, logo: input.garage.logo ?? null }
      const image =
        found.plates.length > 0 ? await maskPlates(input.image, found.plates, brand) : input.image
      const output = await processor.process({ ...input, image })
      const checked = await vision.checker.check(output.image, input.signal)
      if (checked.readable) throw new ProviderError('plate_unmasked')
      return { image: output.image, usage: addUsage(found.usage, output.usage, checked.usage) }
    },
  }
}

/** `VISION_PROVIDER=simulated` on the local stack only, like the pre-fill and the listing. */
function chooseVision(
  get: (name: string) => string | undefined,
  { notes }: SimulationContext,
): PlateVision | null {
  if (get('VISION_PROVIDER') === 'simulated') {
    return { detector: simulatedDetector(notes), checker: simulatedChecker(notes) }
  }
  const key = get('OPENAI_API_KEY')
  return key ? { detector: createOpenAiDetector(key), checker: createOpenAiChecker(key) } : null
}

/**
 * `IMAGE_PROVIDER=simulated` is set on the local stack only; unset means Photoroom, and not configured
 * when its key is missing. Masking needs the vision model too.
 */
export function chooseImageProcessor(
  get: (name: string) => string | undefined,
  context: SimulationContext,
): ImageProcessor {
  if (get('IMAGE_PROVIDER') === 'simulated') {
    return withMasking(simulatedImage(context), chooseVision(get, context))
  }
  const key = get('PHOTOROOM_API_KEY')
  return key ? withMasking(createPhotoroomImage(key), chooseVision(get, context)) : unavailable
}
