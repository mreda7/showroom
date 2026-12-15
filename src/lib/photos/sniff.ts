// The type of a photo, read from its first bytes: the type that the browser declares comes from the
// name of the file, which anyone can change.

export type PhotoType = 'jpeg' | 'png' | 'webp' | 'heic'

/** Enough bytes for every signature, and for the major brand of an `ftyp` box. */
export const SNIFF_BYTES = 16

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))

const startsWith = (bytes: Uint8Array, signature: number[]) =>
  bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte)

/** Major brands of HEIF files that hold HEVC images, as phones write them. */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'mif1', 'msf1']
const HEIC_TYPES = ['image/heic', 'image/heif']
const HEIC_NAME = /\.hei[cf]$/i

/**
 * The type from the bytes. Bytes of no known type are HEIC when the browser or the name says so: the
 * decoder of the browser then decides.
 */
export function sniffPhotoType(
  bytes: Uint8Array,
  declared: { type: string; name: string },
): PhotoType | undefined {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return 'webp'
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') {
    return HEIC_BRANDS.includes(ascii(bytes, 8, 4)) ? 'heic' : undefined
  }
  const isHeic = HEIC_TYPES.includes(declared.type) || HEIC_NAME.test(declared.name)
  return isHeic && bytes.length > 0 ? 'heic' : undefined
}
