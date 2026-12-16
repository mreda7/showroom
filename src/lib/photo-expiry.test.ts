import { expect, test } from 'vitest'

import { isPhotoExpired } from '@/lib/photo-expiry'

const EXPIRY = '2027-02-14T10:00:00.123456+00:00'
const at = (instant: string) => new Date(instant)

test.each([
  ['one millisecond before', '2027-02-14T10:00:00.122Z', false],
  ['at the exact instant', '2027-02-14T10:00:00.123Z', true],
  ['one day after', '2027-02-15T10:00:00.123Z', true],
])('%s the expiry, the photos are expired: %s', (_, now, expired) => {
  expect(isPhotoExpired(EXPIRY, at(now))).toBe(expired)
})

test('a vehicle without an expiry never expires', () => {
  expect(isPhotoExpired(null, at('2099-01-01T00:00:00Z'))).toBe(false)
})
