import { expect, test } from 'vitest'

const unused: number = 'not a number'

test('fails on purpose', () => {
  expect(1).toBe(2)
})
