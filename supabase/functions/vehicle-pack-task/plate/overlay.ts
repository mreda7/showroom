// Draws a plate over each detected plate, in code: the logo of the garage, or its name, or nothing, on
// white. Neither the logo nor the name is ever sent to a provider. The library is pure JS, pinned in
// package.json for the tests and in deno.json for the function.

import { readFile } from 'node:fs/promises'

import { Image } from 'imagescript'

import { detectType } from '../../_shared/image.ts'
import { ProviderError } from '../runner.ts'
import type { Box } from './detect.ts'

/** In pixels, from the top left corner. */
export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface Brand {
  name: string | null
  /** The bytes of `garage_profiles.logo_path`, in the bucket garage-logos. */
  logo: Uint8Array | null
}

/** Of the size of the box, on each side: the boxes of a model are approximate. */
const ENLARGE = 0.1
const WHITE = 0xffffffff
const INK = 0x1a1a1aff
const QUALITY = 90
/** 4096 × 4096: the memory of a function is 256 MB. */
const MAX_PIXELS = 16_777_216
/** Archivo Black, SIL Open Font License 1.1: _shared/fonts/OFL.txt. */
const FONT = new URL('../../_shared/fonts/ArchivoBlack-Regular.ttf', import.meta.url)

/** Rounds away the float noise, so that 0.8 × 200 is 160 and not 160.00000000000003. */
const snap = (value: number) => Math.round(value * 1e6) / 1e6

/** The box enlarged by 10% of its size on each side and clamped to the image, or null when empty. */
export function plateRect(box: Box, width: number, height: number): Rect | null {
  const left = Math.max(0, Math.floor(snap((box.x - box.width * ENLARGE) * width)))
  const right = Math.min(width, Math.ceil(snap((box.x + box.width * (1 + ENLARGE)) * width)))
  const top = Math.max(0, Math.floor(snap((box.y - box.height * ENLARGE) * height)))
  const bottom = Math.min(height, Math.ceil(snap((box.y + box.height * (1 + ENLARGE)) * height)))
  if (right <= left || bottom <= top) return null
  return { left, top, width: right - left, height: bottom - top }
}

type Measure = (text: string, size: number) => number | Promise<number>

/**
 * The size and text of the name within `room`: the full size, then smaller down to half of it, then
 * cut with "…". Null when even "…" does not fit.
 */
export async function fitName(
  name: string,
  room: { width: number; height: number },
  measure: Measure,
): Promise<{ text: string; size: number } | null> {
  const width = room.width * 0.9
  const start = Math.max(1, Math.floor(room.height * 0.6))
  const min = Math.max(1, Math.ceil(start / 2))
  let size = start
  while (size > min && (await measure(name, size)) > width) {
    size = Math.max(min, Math.floor(size * 0.9))
  }
  if ((await measure(name, size)) <= width) return { text: name, size }
  for (let length = name.length - 1; length >= 0; length -= 1) {
    const text = `${name.slice(0, length).trimEnd()}…`
    if ((await measure(text, size)) <= width) return { text, size }
  }
  return null
}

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

async function decodeLogo(bytes: Uint8Array): Promise<Image | null> {
  try {
    return await Image.decode(bytes, { maxPixels: MAX_PIXELS })
  } catch {
    return null
  }
}

/** The logo fitted in the room, or the name, or null for a blank plate. */
async function content(brand: Brand, room: { width: number; height: number }) {
  const logo = brand.logo && (await decodeLogo(brand.logo))
  if (logo) return logo.resize({ width: room.width, height: room.height, fit: 'inside' })
  if (!brand.name) return null
  const bytes = await loadFont()
  const render = (text: string, size: number) =>
    Image.renderText(text, { font: bytes, size, color: INK })
  const fitted = await fitName(
    brand.name,
    room,
    async (text, size) => (await render(text, size)).width,
  )
  return fitted && render(fitted.text, fitted.size)
}

async function drawPlate(image: Image, rect: Rect, brand: Brand) {
  image.composite(new Image(rect.width, rect.height).fill(WHITE), { x: rect.left, y: rect.top })
  const padding = Math.floor(Math.min(rect.width, rect.height) * 0.1)
  const room = { width: rect.width - 2 * padding, height: rect.height - 2 * padding }
  if (room.width < 1 || room.height < 1) return
  let drawn = await content(brand, room)
  if (!drawn) return
  // Never outside the plate.
  if (drawn.width > room.width || drawn.height > room.height) {
    const width = Math.min(drawn.width, room.width)
    const height = Math.min(drawn.height, room.height)
    drawn = drawn.crop(
      Math.floor((drawn.width - width) / 2),
      Math.floor((drawn.height - height) / 2),
      width,
      height,
    )
  }
  image.composite(drawn, {
    x: rect.left + Math.floor((rect.width - drawn.width) / 2),
    y: rect.top + Math.floor((rect.height - drawn.height) / 2),
  })
}

/** The photo with a plate drawn over each box, as a JPEG of quality 90. Only JPEG and PNG are read. */
export async function maskPlates(
  photo: Uint8Array,
  boxes: Box[],
  brand: Brand,
): Promise<Uint8Array> {
  let image: Image
  try {
    if (!detectType(photo, ['image/jpeg', 'image/png'])) throw new Error('type')
    image = await Image.decode(photo, { maxPixels: MAX_PIXELS })
  } catch {
    throw new ProviderError('unsupported_image')
  }
  for (const box of boxes) {
    const rect = plateRect(box, image.width, image.height)
    if (rect) await drawPlate(image, rect, brand)
  }
  return image.encodeJPEG({ quality: QUALITY })
}
