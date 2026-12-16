// The output of the model is untrusted: `checkDraft` refuses it when it is outside the schema or holds a
// fact that only the code may write. Then `insertFacts` adds the year, mileage, price and phone.

import type { Facts } from '../listing-provider.ts'

/** The listing, as the model writes it and as `ad_copy` stores it. */
export type ListingDraft = {
  title: string
  hook: string
  bullets: string[]
  call_to_action: string
}

/** Internal choices: the limits of Leboncoin and La Centrale are not verified. */
export const LIMITS = { title: 60, hook: 200, bullet: 80, minBullets: 2, maxBullets: 6, cta: 160 }

const FIELDS = ['title', 'hook', 'bullets', 'call_to_action']
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

/** What only the code writes, or what has no place in a listing. */
const FORBIDDEN = [
  // A phone number: 8 digits or more, with or without separators.
  /\d(?:[\s.-]?\d){7,}/,
  /€|\beuros?\b/i,
  /\d[\d\s.,]*\s*(?:km|kilom[eè]tres?)\b/i,
  /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:fr|com|net|org|eu|io|be|info)\b/i,
  /\S+@\S+\.\S+/,
  /[<>]/,
]
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g

/** fr-FR, with plain spaces: `12 990`, `9 999,5`. */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat('fr-FR').format(value).replace(/[\u202f\u00a0]/g, ' ')
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value.replace(CONTROL, ' ').trim()
  return clean.length > 0 && clean.length <= max ? clean : null
}

function allowed(value: string, userTitle: string | null): boolean {
  if (FORBIDDEN.some((pattern) => pattern.test(value))) return false
  // A year is a fact of the code, unless it is part of the name the user typed (a Peugeot 2008).
  const titleNumbers: string[] = userTitle?.match(/\d+/g) ?? []
  return (value.match(YEAR) ?? []).every((year) => titleNumbers.includes(year))
}

/** The draft, trimmed, or null when it fails a check: the attempt then fails with `invalid_listing`. */
export function checkDraft(output: unknown, userTitle: string | null): ListingDraft | null {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) return null
  const record = output as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== FIELDS.length || !FIELDS.every((field) => keys.includes(field))) return null

  const title = text(record.title, LIMITS.title)
  const hook = text(record.hook, LIMITS.hook)
  const cta = text(record.call_to_action, LIMITS.cta)
  const raw = record.bullets
  if (!Array.isArray(raw) || raw.length < LIMITS.minBullets || raw.length > LIMITS.maxBullets) {
    return null
  }
  const bullets = raw.map((bullet) => text(bullet, LIMITS.bullet))
  if (title === null || hook === null || cta === null) return null
  if (!bullets.every((bullet): bullet is string => bullet !== null)) return null

  const draft = { title, hook, bullets, call_to_action: cta }
  return [title, hook, cta, ...bullets].every((value) => allowed(value, userTitle)) ? draft : null
}

/** The listing of `ad_copy`: the facts that are set, written by code, and nothing for the others. */
export function insertFacts(draft: ListingDraft, facts: Facts): ListingDraft {
  const { year, mileage, price, phone } = facts
  const bullets = [
    year === null ? null : `Année : ${year}`,
    mileage === null ? null : `Kilométrage : ${formatNumber(mileage)} km`,
    price === null ? null : `Prix : ${formatNumber(price)} €`,
  ].filter((bullet): bullet is string => bullet !== null)
  return {
    title: year === null ? draft.title : `${draft.title} ${year}`,
    hook: draft.hook,
    bullets: [...bullets, ...draft.bullets],
    call_to_action: phone ? `${draft.call_to_action} Appelez le ${phone}.` : draft.call_to_action,
  }
}
