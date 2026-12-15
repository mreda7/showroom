export const INVALID_PHONE = 'Saisissez un numéro de téléphone français valide.'

/** A French number, national or international, with its 9 digits after the prefix. */
const FRENCH = /^(?:\+33|0033|0)([1-9]\d{8})$/
/** Spaces, including the no-break ones, dots and hyphens. */
const SEPARATORS = /[\s.-]/g

/**
 * The number as the database stores it, `0X XX XX XX XX`; null when empty; `invalid` when it is not
 * a French number.
 */
export function normalizePhone(value: string): string | null | 'invalid' {
  const compact = value.replace(SEPARATORS, '')
  if (!compact) return null
  const digits = FRENCH.exec(compact)?.[1]
  if (!digits) return 'invalid'
  return `0${digits[0]} ${digits.slice(1).replace(/(\d{2})(?=\d)/g, '$1 ')}`
}
