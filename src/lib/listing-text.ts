import type { AdCopy } from '@/lib/vehicle-pack'

/**
 * The listing as plain text, for the forms of the listing sites: title, hook, bullets as `- ` lines and
 * call-to-action, with a blank line between parts.
 */
export function listingText({ title, hook, bullets, callToAction }: AdCopy): string {
  const parts = [title, hook, bullets.map((bullet) => `- ${bullet}`).join('\n'), callToAction]
  return parts.filter((part) => part !== '').join('\n\n')
}
