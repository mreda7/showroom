// Checks of uploaded images, shared by the functions. Storage only checks the type that the client
// declares: these read the real type, the size in pixels and the metadata from the bytes themselves.

export const MAX_BYTES = 2_097_152

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
export type ImageType = (typeof IMAGE_TYPES)[number]

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))

// WebP is `RIFF`, four bytes of length, then `WEBP`.
const SIGNATURES: [ImageType, (number | null)[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/webp', [...ascii('RIFF'), null, null, null, null, ...ascii('WEBP')]],
]

/** The type that the first bytes prove, among the accepted ones, or null. */
export function detectType<T extends ImageType = ImageType>(
  bytes: Uint8Array,
  accepted: readonly T[] = IMAGE_TYPES as readonly ImageType[] as readonly T[],
): T | null {
  const found = SIGNATURES.find(
    ([type, signature]) =>
      (accepted as readonly ImageType[]).includes(type) &&
      bytes.length >= signature.length &&
      signature.every((byte, index) => byte === null || bytes[index] === byte),
  )
  return found ? (found[0] as T) : null
}

/** The body, or null as soon as it holds more than `max` bytes, whatever length it declares. */
export async function readAtMost(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(max)
  let length = 0
  if (!body) return bytes.subarray(0, 0)
  const reader = body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return bytes.subarray(0, length)
    if (length + value.length > max) {
      await reader.cancel()
      return null
    }
    bytes.set(value, length)
    length += value.length
  }
}

export interface ImageHeader {
  width: number
  height: number
  /** EXIF or XMP is present: it may hold the GPS position or the camera. */
  metadata: boolean
}

/** Thrown by the readers when the structure runs past the end of the bytes. */
class Truncated extends Error {}

function view(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const check = (offset: number, size: number) => {
    if (offset < 0 || offset + size > bytes.length) throw new Truncated()
  }
  return {
    u8: (offset: number) => (check(offset, 1), data.getUint8(offset)),
    be16: (offset: number) => (check(offset, 2), data.getUint16(offset)),
    be32: (offset: number) => (check(offset, 4), data.getUint32(offset)),
    le16: (offset: number) => (check(offset, 2), data.getUint16(offset, true)),
    le24: (offset: number) => (
      check(offset, 3),
      data.getUint16(offset, true) + (data.getUint8(offset + 2) << 16)
    ),
    le32: (offset: number) => (check(offset, 4), data.getUint32(offset, true)),
    text: (offset: number, length: number) => {
      check(offset, length)
      return String.fromCharCode(...bytes.subarray(offset, offset + length))
    },
    startsWith: (offset: number, end: number, prefix: string) =>
      end - offset >= prefix.length &&
      String.fromCharCode(...bytes.subarray(offset, offset + prefix.length)) === prefix,
  }
}

const XMP_KEYWORD = 'XML:com.adobe.xmp\0'

// Chunks: length, type, data, CRC. IHDR comes first and holds the size.
function readPng(bytes: Uint8Array): ImageHeader | null {
  const read = view(bytes)
  if (read.text(12, 4) !== 'IHDR') return null
  const header = { width: read.be32(16), height: read.be32(20), metadata: false }
  for (let offset = 8; ;) {
    const length = read.be32(offset)
    const type = read.text(offset + 4, 4)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) throw new Truncated()
    if (type === 'eXIf') header.metadata = true
    if (['iTXt', 'tEXt', 'zTXt'].includes(type) && read.startsWith(start, end, XMP_KEYWORD)) {
      header.metadata = true
    }
    if (type === 'IEND') return header
    offset = end + 4
  }
}

// Segments: 0xFF, marker, then a length for all but the standalone markers. The metadata and the frame
// header come before the first scan.
function readJpeg(bytes: Uint8Array): ImageHeader | null {
  const read = view(bytes)
  let size: { width: number; height: number } | null = null
  let metadata = false
  for (let offset = 2; ;) {
    if (read.u8(offset) !== 0xff) return null
    const marker = read.u8(offset + 1)
    if (marker === 0xff) {
      offset += 1 // fill byte
      continue
    }
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2
      continue
    }
    const length = read.be16(offset + 2)
    const start = offset + 4
    const end = offset + 2 + length
    if (length < 2 || end > bytes.length) throw new Truncated()
    // Start of frame: every 0xCn but DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      size = { height: read.be16(start + 1), width: read.be16(start + 3) }
    }
    if (
      marker === 0xe1 &&
      (read.startsWith(start, end, 'Exif\0') ||
        read.startsWith(start, end, 'http://ns.adobe.com/xap/1.0/\0') ||
        read.startsWith(start, end, 'http://ns.adobe.com/xmp/extension/\0'))
    ) {
      metadata = true
    }
    offset = end
  }
  return size ? { ...size, metadata } : null
}

// RIFF chunks: type, little-endian length, data padded to an even length. The size is in the image
// chunk (VP8 or VP8L) and, for an extended file, in VP8X.
function readWebp(bytes: Uint8Array): ImageHeader | null {
  const read = view(bytes)
  const end = Math.min(bytes.length, read.le32(4) + 8)
  let width = 0
  let height = 0
  let image = false
  let metadata = false
  for (let offset = 12; offset + 8 <= end;) {
    const type = read.text(offset, 4)
    const length = read.le32(offset + 4)
    const start = offset + 8
    if (start + length > end) throw new Truncated()
    if (type === 'VP8X') {
      width = Math.max(width, read.le24(start + 4) + 1)
      height = Math.max(height, read.le24(start + 7) + 1)
    } else if (type === 'VP8 ') {
      if (
        read.u8(start + 3) !== 0x9d ||
        read.u8(start + 4) !== 0x01 ||
        read.u8(start + 5) !== 0x2a
      ) {
        return null
      }
      width = Math.max(width, read.le16(start + 6) & 0x3fff)
      height = Math.max(height, read.le16(start + 8) & 0x3fff)
      image = true
    } else if (type === 'VP8L') {
      if (read.u8(start) !== 0x2f) return null
      const bits = read.le32(start + 1)
      width = Math.max(width, (bits & 0x3fff) + 1)
      height = Math.max(height, ((bits >>> 14) & 0x3fff) + 1)
      image = true
    } else if (type === 'EXIF' || type === 'XMP ') {
      metadata = true
    }
    offset = start + length + (length % 2)
  }
  return image ? { width, height, metadata } : null
}

const READERS: Record<ImageType, (bytes: Uint8Array) => ImageHeader | null> = {
  'image/png': readPng,
  'image/jpeg': readJpeg,
  'image/webp': readWebp,
}

/** The size in pixels and the presence of metadata, or null when the header cannot be read. */
export function readImageHeader(bytes: Uint8Array, type: ImageType): ImageHeader | null {
  try {
    const header = READERS[type](bytes)
    return header && header.width > 0 && header.height > 0 ? header : null
  } catch (error) {
    if (error instanceof Truncated) return null
    throw error
  }
}
