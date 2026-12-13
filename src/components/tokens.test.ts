import { expect, test } from 'vitest'

import styles from '@/index.css?raw'

const sources = import.meta.glob<string>(['/src/**/*.tsx', '!/src/**/*.test.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

const RAW_COLOR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(|-(?:white|black|(?:[a-z]+-(?:50|[1-9]00|950)))\b/gi

test('components take their colors from the tokens of index.css', () => {
  expect(Object.keys(sources).length).toBeGreaterThan(0)

  const rawColors = Object.entries(sources).flatMap(([file, source]) =>
    [...source.matchAll(RAW_COLOR)].map(([color]) => `${file}: ${color}`),
  )
  expect(rawColors).toEqual([])
})

/** Relative luminance of a `#rrggbb` token, as WCAG defines it. */
function luminance(token: string): number {
  const color = new RegExp(`--${token}: #([0-9a-f]{6});`).exec(styles)?.[1]
  if (!color) throw new Error(`No color for ${token}`)
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((start) => {
    const channel = parseInt(color.slice(start, start + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

test('the border of a field reaches 3:1 on the background', () => {
  const ratio = (luminance('input') + 0.05) / (luminance('background') + 0.05)

  expect(ratio).toBeGreaterThanOrEqual(3)
})
