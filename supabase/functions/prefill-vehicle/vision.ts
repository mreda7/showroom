// A model that reads a photo of a vehicle. The answer is untrusted data: `validate` checks it.

import { createOpenAiVision } from './openai.ts'
import { simulatedVision } from './simulated.ts'

export interface Suggestion {
  make_model: string | null
  body_style: string | null
  color: string | null
}

export interface Vision {
  suggest(image: Uint8Array, type: string, signal: AbortSignal): Promise<Suggestion>
}

/** The body styles of the listing. */
export const BODY_STYLES = [
  'citadine',
  'berline',
  'break',
  'monospace',
  'suv',
  'coupe',
  'cabriolet',
  'utilitaire',
  'pick-up',
] as const

const MAX_MAKE_MODEL = 80
const MAX_COLOR = 30
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const COLOR = /^[\p{L} -]+$/u

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

/** The suggestion, cleaned, or null when anything is outside the contract. */
export function validate(output: unknown): Suggestion | null {
  if (typeof output !== 'object' || output === null) return null
  const { make_model, body_style, color } = output as Record<string, unknown>
  if (!isNullableString(make_model) || !isNullableString(body_style) || !isNullableString(color)) {
    return null
  }

  const makeModel = make_model === null ? '' : make_model.replace(CONTROL, '').trim()
  if (makeModel.length > MAX_MAKE_MODEL) return null
  if (body_style !== null && !(BODY_STYLES as readonly string[]).includes(body_style)) return null
  if (color !== null && (color.length > MAX_COLOR || !COLOR.test(color))) return null

  return { make_model: makeModel || null, body_style, color: color?.trim() || null }
}

/**
 * The provider of the environment. `VISION_PROVIDER=simulated` is set on the local stack only; unset
 * means OpenAI, and null when its key is missing.
 */
export function chooseVision(get: (name: string) => string | undefined): Vision | null {
  if (get('VISION_PROVIDER') === 'simulated') return simulatedVision
  const key = get('OPENAI_API_KEY')
  return key ? createOpenAiVision(key) : null
}
