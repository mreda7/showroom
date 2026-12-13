import { expect, test } from 'vitest'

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
