import { afterEach, expect, test, vi } from 'vitest'

import { compress, fitSize, MAX_PHOTO_BYTES, processPhoto } from '@/lib/photos/process'

// The canvas parts run in Chromium: `e2e/photo-processing.spec.ts`. jsdom has no canvas, so the
// test of the white background stubs it.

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

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('transparent pixels become white: the canvas is filled with white before the photo', async () => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 200, height: 100, close: vi.fn() })),
  )
  const calls: string[] = []
  const context = {
    fillStyle: '',
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
      calls.push(`fillRect ${context.fillStyle} ${x} ${y} ${width} ${height}`)
    }),
    drawImage: vi.fn(() => {
      calls.push('drawImage')
    }),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(blobOf(10))
  })
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

  const result = await processPhoto(new File([png], 'logo.png', { type: 'image/png' }))

  expect(result.ok).toBe(true)
  expect(calls).toEqual(['fillRect white 0 0 200 100', 'drawImage'])
})
