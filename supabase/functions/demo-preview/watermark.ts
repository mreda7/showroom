// Burns "ShowroomFlash Preview" into the demo image, on the server: the visitor never gets a clean copy.
// The image is reduced first, so the preview is enough to judge the result but too small for a listing.
// One decode, one text rendering and one encode, at most 800 × 800 pixels: see the limits in preview.ts.

import { readFile } from 'node:fs/promises'

import { Image } from 'imagescript'

/** The longest side of the preview, in pixels. A smaller image is never enlarged. */
export const PREVIEW_SIDE = 800
const QUALITY = 80
const TEXT = 'ShowroomFlash Preview'
const OPACITY = 0.4
/** 4096 × 4096, as in plate/overlay.ts: the memory of a function is 256 MB. */
const MAX_PIXELS = 16_777_216
/** Archivo Black, SIL Open Font License 1.1: _shared/fonts/OFL.txt. */
const FONT = new URL('../_shared/fonts/ArchivoBlack-Regular.ttf', import.meta.url)

let font: Promise<Uint8Array> | undefined
function loadFont(): Promise<Uint8Array> {
  font ??= readFile(FONT).then(
    (bytes) => new Uint8Array(bytes),
    (error: unknown) => {
      font = undefined
      throw error
    },
  )
  return font
}

/** The image reduced so that its longest side is at most PREVIEW_SIDE. */
function reduce(image: Image): Image {
  if (Math.max(image.width, image.height) <= PREVIEW_SIDE) return image
  return image.resize({ width: PREVIEW_SIDE, height: PREVIEW_SIDE, fit: 'inside' })
}

/**
 * Rows of text from the top edge to the bottom edge, one across the centre, at least 3. Each row
 * repeats the text across the width, shifted by half a period from the row above.
 */
function stamp(image: Image, text: Image) {
  const { width, height } = image
  const half = Math.max(1, Math.round(height / (2 * text.height * 3)))
  const step = (height - text.height) / (2 * half)
  const period = text.width + text.height * 2
  for (let row = -half; row <= half; row += 1) {
    const y = Math.round(height / 2 - text.height / 2 + row * step)
    const shift = row % 2 === 0 ? 0 : period / 2
    let x = (width - text.width) / 2 + shift
    while (x > -text.width) x -= period
    for (; x < width; x += period) {
      image.composite(text, { x: Math.round(x), y, opacity: OPACITY })
    }
  }
}

/** The JPEG reduced, with the watermark burnt in, at quality 80 and with no metadata. Throws on bad bytes. */
export async function watermark(jpeg: Uint8Array): Promise<Uint8Array> {
  const image = reduce(await Image.decode(jpeg, { maxPixels: MAX_PIXELS, gainMap: false }))
  const size = Math.max(8, Math.round(Math.min(image.width, image.height) / 15))
  const text = await Image.renderText(TEXT, { font: await loadFont(), size })
  stamp(image, text)
  // Without `software: null`, the encoder writes an Exif segment.
  return image.encodeJPEG({ quality: QUALITY, gainMap: false, metadata: { software: null } })
}
