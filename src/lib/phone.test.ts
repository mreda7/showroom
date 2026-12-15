import { expect, test } from 'vitest'

import { normalizePhone } from '@/lib/phone'

test.each([
  ['0612345678', '06 12 34 56 78'],
  ['06 12 34 56 78', '06 12 34 56 78'],
  ['06.12.34.56.78', '06 12 34 56 78'],
  ['06-12-34-56-78', '06 12 34 56 78'],
  ['06 12 34 56 78', '06 12 34 56 78'],
  ['06 12 34 56 78', '06 12 34 56 78'],
  ['+33612345678', '06 12 34 56 78'],
  ['+33 6 12 34 56 78', '06 12 34 56 78'],
  ['0033 1 23 45 67 89', '01 23 45 67 89'],
  ['  09 87 65 43 21 ', '09 87 65 43 21'],
])('"%s" is stored as "%s"', (value, stored) => {
  expect(normalizePhone(value)).toBe(stored)
})

test.each(['', '   '])('"%s" is no phone', (value) => {
  expect(normalizePhone(value)).toBeNull()
})

test.each([
  ['9 digits', '061234567'],
  ['11 digits', '06123456789'],
  ['0 after the prefix', '+33012345678'],
  ['a national number that starts with 00', '0012345678'],
  ['another international prefix', '0044612345678'],
  ['a British number', '+44 7911 123456'],
  ['letters', '06 12 34 56 7A'],
  ['words', 'téléphone'],
])('%s is refused', (_case, value) => {
  expect(normalizePhone(value)).toBe('invalid')
})
