import { unzipSync } from 'fflate'
import { expect, test } from 'vitest'

import { photoFileName, zipPhotos } from '@/lib/photo-zip'

const encode = (text: string) => new TextEncoder().encode(text)

test('the photos are numbered from 1, in their order', () => {
  expect(photoFileName(1)).toBe('showroomflash-1.jpg')
  expect(photoFileName(6)).toBe('showroomflash-6.jpg')
})

test('the ZIP holds each photo under its name, stored without compression', async () => {
  const photos = [encode('front of the car'), encode('back of the car')]

  const zip = await zipPhotos(photos)

  const entries = unzipSync(zip)
  // As plain arrays: the bytes may come from another realm than the expected ones.
  expect(Object.keys(entries)).toEqual(['showroomflash-1.jpg', 'showroomflash-2.jpg'])
  expect(Array.from(entries['showroomflash-1.jpg'] ?? [])).toEqual(Array.from(photos[0] ?? []))
  expect(Array.from(entries['showroomflash-2.jpg'] ?? [])).toEqual(Array.from(photos[1] ?? []))
  // Stored: the bytes of each photo appear as they are.
  const text = new TextDecoder().decode(zip)
  expect(text).toContain('front of the car')
  expect(text).toContain('back of the car')
})
