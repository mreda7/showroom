import { expect, test } from 'vitest'

import { sniffPhotoType } from '@/lib/photos/sniff'

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? ascii(part) : part)))

/** An ISO BMFF `ftyp` box with this major brand, then these compatible brands. */
function ftyp(major: string, ...compatible: string[]) {
  const size = 16 + 4 * compatible.length
  return bytes([0, 0, 0, size], 'ftyp', major, [0, 0, 0, 0], ...compatible)
}

const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
const WEBP = bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 ')
const PLAIN = { type: '', name: 'photo' }

test.each([
  ['JPEG', JPEG, 'jpeg'],
  ['PNG', PNG, 'png'],
  ['WebP', WEBP, 'webp'],
])('%s is found from its bytes', (_case, file, type) => {
  expect(sniffPhotoType(file, PLAIN)).toBe(type)
})

test.each(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'mif1', 'msf1'])(
  'the major brand %s is HEIC',
  (brand) => {
    expect(sniffPhotoType(ftyp(brand), PLAIN)).toBe('heic')
  },
)

test.each([
  ['a GIF', bytes('GIF89a', [1, 0, 1, 0])],
  ['a video', ftyp('isom', 'mp41')],
  ['an AVIF, even compatible with HEIF', ftyp('avif', 'mif1', 'miaf')],
  ['a RIFF that is not WebP', bytes('RIFF', [0x24, 0, 0, 0], 'WAVEfmt ')],
  ['text', bytes('hello, world')],
  ['an empty file', bytes()],
])('%s is not a photo', (_case, file) => {
  expect(sniffPhotoType(file, PLAIN)).toBeUndefined()
})

test.each([
  ['JPEG', JPEG.subarray(0, 2)],
  ['PNG', PNG.subarray(0, 7)],
  ['WebP', WEBP.subarray(0, 11)],
  ['HEIC', ftyp('heic').subarray(0, 11)],
])('a %s cut before the end of its signature is not a photo', (_case, file) => {
  expect(sniffPhotoType(file, PLAIN)).toBeUndefined()
})

test('the bytes win over the declared type and the name', () => {
  expect(sniffPhotoType(JPEG, { type: 'image/heic', name: 'photo.heic' })).toBe('jpeg')
  expect(sniffPhotoType(bytes('GIF89a'), { type: 'image/jpeg', name: 'photo.jpg' })).toBeUndefined()
})

test.each([
  { type: 'image/heic', name: 'photo' },
  { type: 'image/heif', name: 'photo' },
  { type: '', name: 'IMG_0001.HEIC' },
  { type: 'application/octet-stream', name: 'photo.heif' },
])('unknown bytes declared as HEIC ($type, $name) are HEIC', (declared) => {
  expect(sniffPhotoType(bytes([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), declared)).toBe('heic')
})
