import { vi } from 'vitest'

/** What the browser gives to prepare a photo: the decoder and the canvas, which jsdom does not have. */
export function stubPhotoBrowser() {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 2048, height: 1536, close: vi.fn() })),
  )
  const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(new Blob([new Uint8Array(500)], { type: 'image/jpeg' }))
  })
  let urls = 0
  URL.createObjectURL = vi.fn(() => `blob:preview-${++urls}`)
  URL.revokeObjectURL = vi.fn()
}

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])

export const jpeg = (name = 'voiture.jpg') => new File([JPEG_BYTES], name, { type: 'image/jpeg' })
