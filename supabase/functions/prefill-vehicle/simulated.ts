// The provider of the local stack and the tests: no network, no key. ASCII markers in the photo
// choose the outcome.

import type { Vision } from './vision.ts'

const TIMEOUT_MARKER = 'simulate:timeout'
const FAILURE_MARKER = 'simulate:failure'
const SLOW_MS = 6000

const contains = (bytes: Uint8Array, marker: string) =>
  new TextDecoder('latin1').decode(bytes).includes(marker)

export const simulatedVision: Vision = {
  async suggest(image, _type, signal) {
    if (contains(image, FAILURE_MARKER)) throw new Error('simulated failure')
    if (contains(image, TIMEOUT_MARKER)) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, SLOW_MS)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new Error('aborted'))
        })
      })
    }
    return { make_model: 'Peugeot 308', body_style: 'citadine', color: 'gris' }
  },
}
