/** In this order in the links. `utm_term`, `utm_content` and click identifiers are never kept. */
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const

/**
 * The campaign that brought the visitor, read from the address only: nothing is stored on the device.
 * The same rule as `public.campaign_of()`: the server checks it again.
 */
export type Campaign = Partial<Record<(typeof KEYS)[number], string>>

/** The spaces that the database trims. */
const SPACES = /^[ \t\n\v\f\r\u00a0\u202f]+|[ \t\n\v\f\r\u00a0\u202f]+$/g
/** No email, no address, no formula of a spreadsheet. */
const VALUE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** The valid values of `search`, trimmed and lowered, or nothing. */
export function readCampaign(search: string): Campaign | undefined {
  const query = new URLSearchParams(search)
  const campaign: Campaign = {}
  for (const key of KEYS) {
    const value = query.get(key)?.replace(SPACES, '')
    if (value && VALUE.test(value)) campaign[key] = value.toLowerCase()
  }
  return Object.keys(campaign).length > 0 ? campaign : undefined
}

/** `path` with the valid values of `search`, and nothing else. */
export function withCampaign(path: string, search: string): string {
  const campaign = readCampaign(search)
  if (!campaign) return path
  const query = new URLSearchParams()
  for (const key of KEYS) {
    const value = campaign[key]
    if (value) query.set(key, value)
  }
  return `${path}?${query.toString()}`
}
