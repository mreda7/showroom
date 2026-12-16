import { expect, test } from 'vitest'

import { parseDetails } from '@/lib/vehicle-details'
import type { VehicleDetails } from '@/lib/vehicle-draft'

const EMPTY: VehicleDetails = {
  makeModel: '',
  year: '',
  mileage: '',
  fuelGearbox: '',
  price: '',
  notes: '',
}
const NOW = new Date('2026-06-15T12:00:00Z')

const parse = (details: Partial<VehicleDetails>) => parseDetails({ ...EMPTY, ...details }, NOW)

test('empty fields are valid, and parsed as null', () => {
  expect(parse({ makeModel: '  ', notes: '\n' })).toEqual({
    values: {
      makeModel: null,
      year: null,
      mileage: null,
      fuelGearbox: null,
      price: null,
      notes: null,
    },
    errors: {},
  })
})

test('filled fields are trimmed and parsed', () => {
  expect(
    parse({
      makeModel: ' Peugeot 308 ',
      year: '2019',
      mileage: '68 000 km',
      fuelGearbox: ' Manuelle · Diesel ',
      price: '17 990 €',
      notes: ' Première main ',
    }),
  ).toEqual({
    values: {
      makeModel: 'Peugeot 308',
      year: 2019,
      mileage: 68000,
      fuelGearbox: 'Manuelle · Diesel',
      price: 17990,
      notes: 'Première main',
    },
    errors: {},
  })
})

test.each([
  ['1899', 'invalid_year'],
  ['1900', undefined],
  ['2027', undefined],
  ['2028', 'invalid_year'],
  ['19', 'invalid_year'],
  ['20 19', undefined],
  ['2019.5', 'invalid_year'],
])('the year %j gives the error %j', (year, error) => {
  expect(parse({ year }).errors.year).toBe(error)
})

test.each([
  ['-1', 'invalid_mileage'],
  ['0', undefined],
  ['999 999', undefined],
  ['999999 KM', undefined],
  ['1 000 000', 'invalid_mileage'],
  ['68.000', 'invalid_mileage'],
  ['km', 'invalid_mileage'],
])('the mileage %j gives the error %j', (mileage, error) => {
  expect(parse({ mileage }).errors.mileage).toBe(error)
})

test.each([
  ['17 990 €', undefined, 17990],
  ['17 990€', undefined, 17990],
  ['17,5', 'invalid_price', null],
  ['0', 'invalid_price', null],
  ['1', undefined, 1],
  ['9 999 999', undefined, 9999999],
  ['10 000 000', 'invalid_price', null],
  ['€', 'invalid_price', null],
])('the price %j gives the error %j', (price, error, value) => {
  const parsed = parse({ price })
  expect(parsed.errors.price).toBe(error)
  expect(parsed.values.price).toBe(value)
})

test('an error is a code, never the value', () => {
  const { errors } = parse({ year: 'abcd', mileage: 'beaucoup', price: 'cher' })

  expect(errors).toEqual({
    year: 'invalid_year',
    mileage: 'invalid_mileage',
    price: 'invalid_price',
  })
})

test('text fields are cut at their maximum length', () => {
  const { values } = parse({
    makeModel: 'a'.repeat(100),
    fuelGearbox: 'b'.repeat(100),
    notes: 'c'.repeat(600),
  })

  expect(values.makeModel).toHaveLength(80)
  expect(values.fuelGearbox).toHaveLength(60)
  expect(values.notes).toHaveLength(500)
})
