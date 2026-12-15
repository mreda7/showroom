// Prepares a vehicle photo in the browser before it is sent: upright, fitted within 1024 × 1024 px
// without cropping, re-encoded as a JPEG of 2 MB at most. The canvas writes no metadata, so the
// position and the camera of the original are lost. Only browser APIs: no library, worker or
// WebAssembly, which the CSP forbids.

import { SNIFF_BYTES, sniffPhotoType } from '@/lib/photos/sniff'

/** The largest width or height, as the function `raw-upload` checks. */
export const MAX_SIDE = 1024
/** The size limit of the bucket `raw-uploads`. */
export const MAX_PHOTO_BYTES = 2_097_152
/** Tried in order, until the file fits. */
export const QUALITIES = [0.85, 0.75, 0.65, 0.5]

export type PhotoFailure = 'unsupported' | 'heic_undecodable' | 'unreadable' | 'too_large'

export type ProcessedPhoto =
  { ok: true; blob: Blob; width: number; height: number } | { ok: false; reason: PhotoFailure }

/** The size within `MAX_SIDE` × `MAX_SIDE`, with the same ratio, never enlarged. */
export function fitSize(width: number, height: number) {
  const scale = Math.min(1, MAX_SIDE / width, MAX_SIDE / height)
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

/** The file of the first quality that fits in `MAX_PHOTO_BYTES`. */
export async function compress(
  encode: (quality: number) => Promise<Blob | null>,
): Promise<Blob | 'too_large' | 'unreadable'> {
  for (const quality of QUALITIES) {
    const blob = await encode(quality)
    if (!blob) return 'unreadable'
    if (blob.size <= MAX_PHOTO_BYTES) return blob
  }
  return 'too_large'
}

const failure = (reason: PhotoFailure): ProcessedPhoto => ({ ok: false, reason })

export async function processPhoto(file: File): Promise<ProcessedPhoto> {
  let bitmap: ImageBitmap
  try {
    const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())
    const type = sniffPhotoType(head, file)
    if (!type) return failure('unsupported')
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      return failure(type === 'heic' ? 'heic_undecodable' : 'unreadable')
    }
  } catch {
    return failure('unreadable')
  }

  try {
    const { width, height } = fitSize(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return failure('unreadable')
    // A JPEG has no transparency: transparent pixels would turn black.
    context.fillStyle = 'white'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    const blob = await compress(
      (quality) =>
        new Promise((resolve) => {
          canvas.toBlob(resolve, 'image/jpeg', quality)
        }),
    )
    return blob instanceof Blob ? { ok: true, blob, width, height } : failure(blob)
  } catch {
    return failure('unreadable')
  } finally {
    bitmap.close()
  }
}
