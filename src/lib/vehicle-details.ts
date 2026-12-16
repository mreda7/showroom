import type { VehicleDetails } from '@/lib/vehicle-draft'

/** Longest text kept, per field. The inputs stop there too. */
export const MAX_LENGTH = { makeModel: 80, fuelGearbox: 60, notes: 500 } as const

const FIRST_YEAR = 1900
const MAX_MILEAGE = 999_999
const MAX_PRICE = 9_999_999

/** The details, ready for the generation. An empty field is null. */
export interface DetailValues {
  makeModel: string | null
  year: number | null
  mileage: number | null
  fuelGearbox: string | null
  price: number | null
  notes: string | null
}

/** A code per invalid field: never the value, which may be logged. */
export interface DetailErrors {
  year?: 'invalid_year'
  mileage?: 'invalid_mileage'
  price?: 'invalid_price'
}

/** The last year accepted: next year's models are already sold. */
export const lastYear = (now: Date) => now.getFullYear() + 1

function text(raw: string, max: number): string | null {
  const trimmed = raw.trim().slice(0, max).trim()
  return trimmed === '' ? null : trimmed
}

/**
 * A whole number between `min` and `max`, with an optional unit at the end. Spaces, including
 * non-breaking ones, are ignored. `undefined` for a filled invalid value.
 */
function wholeNumber(
  raw: string,
  { min, max, unit, digits = '\\d+' }: { min: number; max: number; unit?: RegExp; digits?: string },
): number | null | undefined {
  const compact = raw.replace(/\s/g, '')
  if (compact === '') return null
  const unitPattern = unit ? `(?:${unit.source})?` : ''
  const match = new RegExp(`^(${digits})${unitPattern}$`, 'i').exec(compact)
  if (!match?.[1]) return undefined
  const value = Number(match[1])
  return value >= min && value <= max ? value : undefined
}

/** Checks and parses the fields of step 2, as typed. Every field is optional. */
export function parseDetails(
  raw: VehicleDetails,
  now = new Date(),
): { values: DetailValues; errors: DetailErrors } {
  const year = wholeNumber(raw.year, { min: FIRST_YEAR, max: lastYear(now), digits: '\\d{4}' })
  const mileage = wholeNumber(raw.mileage, { min: 0, max: MAX_MILEAGE, unit: /km/ })
  const price = wholeNumber(raw.price, { min: 1, max: MAX_PRICE, unit: /€/ })

  const errors: DetailErrors = {}
  if (year === undefined) errors.year = 'invalid_year'
  if (mileage === undefined) errors.mileage = 'invalid_mileage'
  if (price === undefined) errors.price = 'invalid_price'

  return {
    values: {
      makeModel: text(raw.makeModel, MAX_LENGTH.makeModel),
      year: year ?? null,
      mileage: mileage ?? null,
      fuelGearbox: text(raw.fuelGearbox, MAX_LENGTH.fuelGearbox),
      price: price ?? null,
      notes: text(raw.notes, MAX_LENGTH.notes),
    },
    errors,
  }
}
