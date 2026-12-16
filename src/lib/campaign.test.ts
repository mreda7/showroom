import { describe, expect, test } from 'vitest'

import { readCampaign, withCampaign } from '@/lib/campaign'

const FULL = '?utm_source=salon&utm_medium=print&utm_campaign=spring-2027'

describe('readCampaign', () => {
  test('keeps the three values of a campaign', () => {
    expect(readCampaign(FULL)).toEqual({
      utm_source: 'salon',
      utm_medium: 'print',
      utm_campaign: 'spring-2027',
    })
  })

  test('accepts an address without the question mark', () => {
    expect(readCampaign('utm_source=salon')).toEqual({ utm_source: 'salon' })
  })

  test('lowers uppercase and trims spaces', () => {
    expect(readCampaign('?utm_source=%20Salon.Paris_2%20&utm_medium=PRINT')).toEqual({
      utm_source: 'salon.paris_2',
      utm_medium: 'print',
    })
  })

  test('accepts 64 characters, not 65', () => {
    expect(readCampaign(`?utm_source=${'a'.repeat(64)}`)).toEqual({ utm_source: 'a'.repeat(64) })
    expect(readCampaign(`?utm_source=${'a'.repeat(65)}`)).toBeUndefined()
  })

  test.each([
    ['an email', 'owner%40example.test'],
    ['a space inside', 'spring%20sale'],
    ['an address', 'https%3A%2F%2Fexample.test'],
    ['a leading =', '%3Dsum(1)'],
    ['a leading +', '%2B33'],
    ['a leading -', '-sale'],
    ['a control character', 'sale%07'],
    ['an empty value', ''],
    ['a blank value', '%20%20'],
    ['an accent', 'été'],
  ])('drops %s', (_case, value) => {
    expect(readCampaign(`?utm_source=${value}&utm_medium=print`)).toEqual({ utm_medium: 'print' })
  })

  test('never keeps other parameters, search text and click identifiers included', () => {
    expect(
      readCampaign('?utm_term=used+car&utm_content=banner&gclid=abc&fbclid=def&source=salon'),
    ).toBeUndefined()
  })

  test('gives nothing without a valid value', () => {
    expect(readCampaign('')).toBeUndefined()
    expect(readCampaign('?utm_source=%40&utm_medium=')).toBeUndefined()
  })
})

describe('withCampaign', () => {
  test('adds the valid values, in the order source, medium, campaign', () => {
    expect(
      withCampaign(
        '/inscription',
        '?utm_campaign=spring&gclid=abc&utm_medium=print&utm_source=salon',
      ),
    ).toBe('/inscription?utm_source=salon&utm_medium=print&utm_campaign=spring')
  })

  test('adds only the valid values, lowered', () => {
    expect(withCampaign('/connexion', '?utm_source=SALON&utm_medium=%40&utm_term=x')).toBe(
      '/connexion?utm_source=salon',
    )
  })

  test('leaves the path as it is without a valid value', () => {
    expect(withCampaign('/inscription', '')).toBe('/inscription')
    expect(withCampaign('/inscription', '?utm_source=%40&next=1')).toBe('/inscription')
  })
})
