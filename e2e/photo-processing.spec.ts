import { expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

import { stack } from './acceptance/support/stack.ts'
import { test } from './acceptance/support/vehicle-draft.ts'
import { logIn } from './support/signed-in.ts'

// jsdom has no canvas: the decoding, the orientation and the compression are proven here, in Chromium.

const MAX_BYTES = 2_097_152

/** A JPEG of 1600 × 1200 px drawn by the browser: red on the left half, blue on the right half. */
async function drawLandscape(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 1200
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No canvas')
    context.fillStyle = 'red'
    context.fillRect(0, 0, 800, 1200)
    context.fillStyle = 'blue'
    context.fillRect(800, 0, 800, 1200)
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.9)
    })
    if (!blob) throw new Error('No JPEG')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  })
  return Buffer.from(base64, 'base64')
}

/**
 * An EXIF segment (APP1), big-endian: orientation 6 (turn 90° clockwise to show it) and a fictitious
 * GPS latitude, which the stored photo must not hold.
 */
function exifSegment(): Buffer {
  const tiff = Buffer.alloc(92)
  tiff.write('MM', 0, 'ascii')
  tiff.writeUInt16BE(42, 2)
  tiff.writeUInt32BE(8, 4)
  // IFD0: orientation, then the offset of the GPS IFD.
  tiff.writeUInt16BE(2, 8)
  tiff.writeUInt16BE(0x0112, 10)
  tiff.writeUInt16BE(3, 12)
  tiff.writeUInt32BE(1, 14)
  tiff.writeUInt16BE(6, 18)
  tiff.writeUInt16BE(0x8825, 22)
  tiff.writeUInt16BE(4, 24)
  tiff.writeUInt32BE(1, 26)
  tiff.writeUInt32BE(38, 30)
  tiff.writeUInt32BE(0, 34)
  // GPS IFD: latitude reference, then the latitude as three rationals.
  tiff.writeUInt16BE(2, 38)
  tiff.writeUInt16BE(0x0001, 40)
  tiff.writeUInt16BE(2, 42)
  tiff.writeUInt32BE(2, 44)
  tiff.write('N\0', 48, 'ascii')
  tiff.writeUInt16BE(0x0002, 52)
  tiff.writeUInt16BE(5, 54)
  tiff.writeUInt32BE(3, 56)
  tiff.writeUInt32BE(68, 60)
  tiff.writeUInt32BE(0, 64)
  ;[48, 1, 51, 1, 0, 1].forEach((value, index) => tiff.writeUInt32BE(value, 68 + 4 * index))

  const header = Buffer.from('Exif\0\0', 'ascii')
  const marker = Buffer.alloc(4)
  marker.writeUInt16BE(0xffe1, 0)
  marker.writeUInt16BE(2 + header.length + tiff.length, 2)
  return Buffer.concat([marker, header, tiff])
}

/** The markers of the segments before the image data, and the size from the frame header. */
function readJpeg(bytes: Buffer) {
  expect(bytes.readUInt16BE(0)).toBe(0xffd8)
  const markers: number[] = []
  let size: { width: number; height: number } | undefined
  let offset = 2
  while (offset + 4 <= bytes.length) {
    const marker = bytes.readUInt16BE(offset)
    if (marker === 0xffda || marker === 0xffd9) break
    markers.push(marker)
    const isFrame =
      marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)
    if (isFrame) {
      size = { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
    }
    offset += 2 + bytes.readUInt16BE(offset + 2)
  }
  return { markers, size }
}

/** The color at a point of a JPEG, decoded by the browser. */
async function colorsAt(page: Page, bytes: Buffer, points: [number, number][]) {
  return page.evaluate(
    async ({ base64, points }) => {
      const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('No canvas')
      context.drawImage(bitmap, 0, 0)
      return points.map(([x, y]) => {
        const [red = 0, , blue = 0] = context.getImageData(x, y, 1, 1).data
        return red > blue ? 'red' : 'blue'
      })
    },
    { base64: bytes.toString('base64'), points },
  )
}

test('a turned JPEG with a position is stored upright, fitted, without metadata', async ({
  dealer,
  page,
}) => {
  await logIn(page, dealer)
  const landscape = await drawLandscape(page)
  const turned = Buffer.concat([landscape.subarray(0, 2), exifSegment(), landscape.subarray(2)])
  expect(readJpeg(turned).markers).toContain(0xffe1)

  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith('/functions/v1/raw-upload') && response.request().method() === 'POST',
  )
  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Galerie', exact: true }).click()
  await (await opened).setFiles({ name: 'voiture.jpg', mimeType: 'image/jpeg', buffer: turned })
  const response = await answer
  expect(response.status()).toBe(200)
  const { path } = (await response.json()) as { path: string }
  await expect(page.getByRole('img', { name: 'Photo 1', exact: true })).toBeVisible()

  const admin = createClient(stack.apiUrl, stack.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await admin.storage.from('raw-uploads').download(path)
  if (error) throw error
  const stored = Buffer.from(await data.arrayBuffer())

  expect(stored.length).toBeLessThanOrEqual(MAX_BYTES)
  const { markers, size } = readJpeg(stored)
  expect(markers).not.toContain(0xffe1)
  expect(stored.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false)
  // Upright: 1200 × 1600 once turned, then fitted within 1024 × 1024.
  expect(size).toEqual({ width: 768, height: 1024 })
  // The left of the file is the top of the scene.
  expect(
    await colorsAt(page, stored, [
      [384, 200],
      [384, 824],
    ]),
  ).toEqual(['red', 'blue'])
})
