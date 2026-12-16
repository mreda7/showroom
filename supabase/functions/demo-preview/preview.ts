// The generation of the demo: the M2 photo pipeline (vehicle-pack-task/image-provider.ts), always with the
// plate masked by a neutral ShowroomFlash plate, then the watermark. Only the watermarked JPEG is returned:
// neither the photo nor Photoroom's output is stored, logged or answered.
//
// Limits of a Supabase Edge Function: 2 s of CPU time per request (the wait on the providers does not
// count) and 256 MB of memory, per https://supabase.com/docs/guides/functions/limits (not re-checked when
// written, 2026-12-16). So the photo is at most 1024 px (demo.ts), and the work on the pixels is at most
// two decodes and two encodes of at most 1 MP (the plate in plate/overlay.ts, then the watermark), with
// the text rendered once. The `{ status, duration }` log line of demo.ts watches it on preview.

import { chooseImageProcessor } from '../vehicle-pack-task/image-provider.ts'
import type { Generate } from './demo.ts'
import { watermark } from './watermark.ts'

/** Drawn on the plate in code: the name on white, no logo. Never sent to a provider. */
const DEMO_GARAGE = { name: 'ShowroomFlash', logo: null }

/**
 * One provider attempt, no retry. Masking fails closed: without the vision provider, on a detector or
 * checker error, or with a plate still readable, it throws.
 */
export function createDemoGenerator(get: (name: string) => string | undefined): Generate {
  return async ({ photo, decor, simulate, signal }) => {
    // The simulated providers read `[simulate:…]` markers, as in the notes of a vehicle.
    const notes = simulate ? `[simulate:${simulate}]` : null
    const processor = chooseImageProcessor(get, { notes, position: 0 })
    const { image } = await processor.process({
      image: photo,
      decor,
      maskPlate: true,
      garage: DEMO_GARAGE,
      signal,
    })
    return watermark(image)
  }
}
