// The three decors of a pack, as fixed Photoroom parameters: the same decor sends the same parameters
// for every photo, so that a pack looks consistent. Names and values from
// https://docs.photoroom.com/getting-started/api-reference-openapi,
// https://docs.photoroom.com/image-editing-api-plus-plan/ai-backgrounds and
// https://docs.photoroom.com/image-editing-api-plus-plan/ai-shadows (checked 2026-12-16).
//
// The car is cut out and laid on the new background: no parameter relights, beautifies or redraws it.

import type { Decor } from '../runner.ts'

/** Every decor: the cut-out car, a soft shadow on the ground, a JPEG. */
const COMMON = {
  removeBackground: 'true',
  // The prompt stays as written: by default, Photoroom adds a description of the subject to it.
  'background.expandPrompt.mode': 'ai.never',
  padding: '0.08',
  // With every override set, the shadow is deterministic.
  'shadow.mode': 'ai.auto-with-overrides',
  'shadow.subjectPoseOverride': 'upright',
  'export.format': 'jpeg',
} as const

const DECORS: Record<Decor, Record<string, string>> = {
  modern_showroom: {
    'background.prompt':
      'Inside a modern car dealership showroom, polished light grey concrete floor, large glass windows, soft diffuse ceiling lights, clean and empty, photorealistic',
    'background.seed': '117879368',
    'shadow.softnessOverride': '0.8',
    'shadow.intensityOverride': '0.6',
    'shadow.spreadOverride': 'short',
    'shadow.directionOverride': 'behind',
  },
  bright_studio: {
    'background.prompt':
      'Bright white photo studio with a seamless white cyclorama wall and floor, even soft studio lighting, clean and empty, photorealistic',
    'background.seed': '55994449',
    'shadow.softnessOverride': '0.9',
    'shadow.intensityOverride': '0.5',
    'shadow.spreadOverride': 'short',
    'shadow.directionOverride': 'behind',
  },
  clean_outdoor: {
    'background.prompt':
      'Clean outdoor parking area with smooth grey asphalt, trimmed green hedges in the distance, clear sky, soft daylight, empty, photorealistic',
    'background.seed': '48672244',
    'shadow.softnessOverride': '0.6',
    'shadow.intensityOverride': '0.7',
    'shadow.spreadOverride': 'medium',
    'shadow.directionOverride': 'behindLeft',
  },
}

/** The form fields of a decor, besides the photo. */
export function decorParameters(decor: Decor): Record<string, string> {
  return { ...COMMON, ...DECORS[decor] }
}
