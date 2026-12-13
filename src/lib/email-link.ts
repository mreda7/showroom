export type LinkType = 'email' | 'recovery'

/** The token of `#token_hash=…&type=…`, or nothing when the link is for something else. */
export function readEmailLink(hash: string, type: LinkType): string | undefined {
  const values = new URLSearchParams(hash.replace(/^#/, ''))
  if (values.get('type') !== type) return undefined
  return values.get('token_hash') || undefined
}
