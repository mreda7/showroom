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

  expect(unzipSync(zip)).toEqual({
    'showroomflash-1.jpg': photos[0],
    'showroomflash-2.jpg': photos[1],
  })
  // Stored: the bytes of each photo appear as they are.
  const text = new TextDecoder().decode(zip)
  expect(text).toContain('front of the car')
  expect(text).toContain('back of the car')
})
