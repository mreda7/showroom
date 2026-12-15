import { expect, test, vi } from 'vitest'

import { compress, fitSize, MAX_PHOTO_BYTES } from '@/lib/photos/process'

// The canvas parts run in Chromium: `e2e/photo-processing.spec.ts`. jsdom has no canvas.

test.each([
  ['a landscape photo', 4032, 3024, 1024, 768],
  ['a portrait photo', 3024, 4032, 768, 1024],
  ['a square photo', 2000, 2000, 1024, 1024],
  ['a panorama', 8000, 1000, 1024, 128],
  ['a photo of 1024 px exactly', 1024, 700, 1024, 700],
  ['a photo smaller than 1024 px, never enlarged', 640, 480, 640, 480],
  ['a size that rounds', 3000, 2001, 1024, 683],
])('%s of %i × %i is fitted to %i × %i', (_case, width, height, fitWidth, fitHeight) => {
  expect(fitSize(width, height)).toEqual({ width: fitWidth, height: fitHeight })
})

test('the ratio is kept, without cropping', () => {
  const { width, height } = fitSize(4000, 2250)

  expect(width).toBe(1024)
  expect(Math.abs(width / height - 4000 / 2250)).toBeLessThan(0.01)
})

const blobOf = (size: number) => new Blob([new Uint8Array(size)], { type: 'image/jpeg' })

test('the first quality whose file fits is kept', async () => {
  const sizes: Record<number, number> = {
    0.85: MAX_PHOTO_BYTES + 1,
    0.75: MAX_PHOTO_BYTES,
    0.65: 1000,
  }
  const encode = vi.fn((quality: number) => Promise.resolve(blobOf(sizes[quality] ?? 0)))

  const result = await compress(encode)

  expect(encode.mock.calls.map(([quality]) => quality)).toEqual([0.85, 0.75])
  expect(result).toBeInstanceOf(Blob)
  expect((result as Blob).size).toBe(MAX_PHOTO_BYTES)
})

test('a file that fits at 0.85 is encoded once', async () => {
  const encode = vi.fn(() => Promise.resolve(blobOf(10)))

  await compress(encode)

  expect(encode.mock.calls).toEqual([[0.85]])
})

test('still above 2 MB at 0.5, the photo is too large', async () => {
  const encode = vi.fn<(quality: number) => Promise<Blob>>(() =>
    Promise.resolve(blobOf(MAX_PHOTO_BYTES + 1)),
  )

  expect(await compress(encode)).toBe('too_large')
  expect(encode.mock.calls.map(([quality]) => quality)).toEqual([0.85, 0.75, 0.65, 0.5])
})

test('a canvas that gives no file makes the photo unreadable', async () => {
  expect(await compress(() => Promise.resolve(null))).toBe('unreadable')
})
