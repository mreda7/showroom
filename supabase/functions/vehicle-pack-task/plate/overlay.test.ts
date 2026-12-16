// @vitest-environment node
import { Image } from 'imagescript'
import { describe, expect, test } from 'vitest'

import { fitName, maskPlates, plateRect } from './overlay.ts'

/** A fake font: each character is half as wide as the size. */
const measure = (text: string, size: number) => text.length * size * 0.5

describe('the plate rectangle', () => {
  test('is the box enlarged by 10% of its size on each side, in pixels', () => {
    expect(plateRect({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, 200, 100)).toEqual({
      left: 40,
      top: 47,
      width: 120,
      height: 31,
    })
  })

  test('is clamped to the image', () => {
    expect(plateRect({ x: 0.95, y: 0.95, width: 0.05, height: 0.05 }, 200, 100)).toEqual({
      left: 189,
      top: 94,
      width: 11,
      height: 6,
    })
    expect(plateRect({ x: 0, y: 0, width: 1, height: 1 }, 200, 100)).toEqual({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
    })
  })

  test('an empty box gives no rectangle', () => {
    expect(plateRect({ x: 0.5, y: 0.5, width: 0, height: 0.1 }, 200, 100)).toBeNull()
  })
})

describe('the garage name on the plate', () => {
  const room = { width: 200, height: 40 }

  test('a short name keeps its full size', async () => {
    const fitted = await fitName('Garage', room, measure)

    expect(fitted).not.toBeNull()
    expect(fitted?.text).toBe('Garage')
    const size = fitted?.size ?? 0
    expect(size).toBeGreaterThan(room.height / 2)
    expect(size).toBeLessThanOrEqual(room.height)
  })

  test('a longer name is shrunk until it fits, and stays whole', async () => {
    const full = await fitName('Garage', room, measure)
    const fitted = await fitName('Garage du Centre', room, measure)

    expect(fitted?.text).toBe('Garage du Centre')
    expect(fitted?.size).toBeLessThan(full?.size ?? 0)
    expect(measure(fitted?.text ?? '', fitted?.size ?? 0)).toBeLessThanOrEqual(room.width)
  })

  test('a name too long even when shrunk is cut with an ellipsis', async () => {
    const name = 'Garage Automobile du Centre Ville et des Environs'
    const fitted = await fitName(name, room, measure)

    expect(fitted?.text).toMatch(/…$/)
    expect(fitted?.text).not.toMatch(/ …$/)
    expect(name.startsWith(fitted?.text.slice(0, -1) ?? 'none')).toBe(true)
    expect(measure(fitted?.text ?? '', fitted?.size ?? 0)).toBeLessThanOrEqual(room.width)
  })

  test('no room at all: nothing is written', async () => {
    expect(await fitName('Garage', { width: 4, height: 40 }, measure)).toBeNull()
  })
})

describe('the formats', () => {
  test('an upload that is neither JPEG nor PNG is refused as unsupported_image', async () => {
    const webp = new Uint8Array([
      ...new TextEncoder().encode('RIFF'),
      0,
      0,
      0,
      0,
      ...new TextEncoder().encode('WEBPVP8 '),
    ])
    const box = { x: 0.35, y: 0.86, width: 0.3, height: 0.08 }

    await expect(maskPlates(webp, [box], { name: 'Garage', logo: null })).rejects.toMatchObject({
      code: 'unsupported_image',
    })
  })

  test('a PNG is masked and comes out as a JPEG', async () => {
    const png = await new Image(64, 48).fill(0x808080ff).encodePNG()
    const box = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 }

    const output = await maskPlates(png, [box], { name: null, logo: null })

    expect([...output.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
    const decoded = await Image.decode(output)
    expect([decoded.width, decoded.height]).toEqual([64, 48])
  })
})
