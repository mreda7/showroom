import type { PhotoFailure } from '@/lib/photos/process'

export const FORMAT_MESSAGE = 'Format non pris en charge. Choisissez une photo JPEG, PNG ou WebP.'

/** The message of each photo that cannot be prepared in the browser. */
export const PHOTO_FAILURES: Record<PhotoFailure, string> = {
  unsupported: FORMAT_MESSAGE,
  heic_undecodable:
    'Votre navigateur ne peut pas lire cette photo HEIC. Choisissez une photo JPEG, PNG ou WebP.',
  unreadable: 'Impossible de lire cette photo.',
  too_large: 'Cette photo est trop lourde. Choisissez une autre photo.',
}
