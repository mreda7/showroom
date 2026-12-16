// @vitest-environment node
import { Image } from 'imagescript'
import { describe, expect, test } from 'vitest'

import { readImageHeader } from '../_shared/image.ts'
import { watermark } from './watermark.ts'

const GRAY = 0x606060ff

const photo = (width: number, height: number, metadata = {}) =>
  new Image(width, height).fill(GRAY).encodeJPEG({ quality: 90, metadata })

/** The share of pixels in rows [from, to) that the white text made clearly lighter than the gray. */
function lighterShare(image: Image, from: number, to: number): number {
  let lighter = 0
  let total = 0
  for (let y = Math.floor(from); y < Math.ceil(to); y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const offset = (y * image.width + x) * 4
      if ((image.bitmap[offset] ?? 0) > 0x60 + 30) lighter += 1
      total += 1
    }
  }
  return lighter / total
}

/** The APP1 segments (Exif, XMP) before the first scan. */
function app1Count(jpeg: Uint8Array): number {
  let count = 0
  for (let offset = 2; offset + 4 <= jpeg.length;) {
    const marker = jpeg[offset + 1] ?? 0
    if (marker === 0xda) break
    if (marker === 0xe1) count += 1
    offset += 2 + (((jpeg[offset + 2] ?? 0) << 8) | (jpeg[offset + 3] ?? 0))
  }
  return count
}

describe('the watermark', () => {
  test.each([
    [1024, 768, 800, 600],
    [768, 1024, 600, 800],
    [1024, 1024, 800, 800],
  ])('%i × %i is reduced to %i × %i', async (width, height, outWidth, outHeight) => {
    const output = await watermark(await photo(width, height))

    expect(readImageHeader(output, 'image/jpeg')).toMatchObject({
      width: outWidth,
      height: outHeight,
    })
  })

  test('a smaller photo is never enlarged', async () => {
    const output = await watermark(await photo(400, 300))

    expect(readImageHeader(output, 'image/jpeg')).toMatchObject({ width: 400, height: 300 })
  })

  test('rows of text cover the top, the centre and the bottom', async () => {
    const image = await Image.decode(await watermark(await photo(1024, 768)))
    const { height } = image

    expect(lighterShare(image, 0, height * 0.1)).toBeGreaterThan(0.01)
    expect(lighterShare(image, height * 0.45, height * 0.55)).toBeGreaterThan(0.01)
    expect(lighterShare(image, height * 0.9, height)).toBeGreaterThan(0.01)
  })

  test('the text is translucent: the photo still shows through', async () => {
    const image = await Image.decode(await watermark(await photo(1024, 768)))

    let white = 0
    for (let offset = 0; offset < image.bitmap.length; offset += 4) {
      if ((image.bitmap[offset] ?? 0) > 240) white += 1
    }
    expect(white).toBe(0)
  })

  test('the output has no metadata, even when the input had some', async () => {
    const output = await watermark(await photo(640, 480, { author: 'Someone', comment: 'x' }))

    expect(readImageHeader(output, 'image/jpeg')?.metadata).toBe(false)
    expect(app1Count(output)).toBe(0)
  })

  test('bytes that are not an image are refused', async () => {
    await expect(watermark(new Uint8Array([0xff, 0xd8, 0xff, 0, 1, 2]))).rejects.toThrow()
  })
})
