import { INVALID_EMAIL } from '@/lib/account-messages'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_EMAIL = 254
const MAX_GARAGE_NAME = 80
const MIN_PASSWORD = 10
/** The server ignores what comes after. */
const MAX_PASSWORD_BYTES = 72

export const PASSWORD_HINT = `${MIN_PASSWORD} caractères au minimum.`

/** As the database counts: an emoji is one character. */
const countCharacters = (value: string) => [...value].length

// Each one returns the message to show, or nothing. Names and addresses are already trimmed.

export function checkGarageName(name: string): string | undefined {
  if (!name) return 'Indiquez le nom de votre garage.'
  return countCharacters(name) > MAX_GARAGE_NAME
    ? `${MAX_GARAGE_NAME} caractères au maximum.`
    : undefined
}

export function checkEmail(email: string): string | undefined {
  return email.length <= MAX_EMAIL && EMAIL.test(email) ? undefined : INVALID_EMAIL
}

export function checkPassword(password: string): string | undefined {
  if (countCharacters(password) < MIN_PASSWORD) return PASSWORD_HINT
  return new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES
    ? 'Ce mot de passe est trop long.'
    : undefined
}
