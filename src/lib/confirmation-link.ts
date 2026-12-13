/** The token of `#token_hash=…&type=email`, or nothing when the link is for something else. */
export function readConfirmationToken(hash: string): string | undefined {
  const values = new URLSearchParams(hash.replace(/^#/, ''))
  if (values.get('type') !== 'email') return undefined
  return values.get('token_hash') || undefined
}
