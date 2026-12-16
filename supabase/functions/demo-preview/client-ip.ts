// The client IP of a demo request, kept only as an HMAC-SHA-256 with a server secret. An IPv6 address is
// grouped by its /64, the block that one subscriber usually holds. The raw IP never leaves this module
// except as its HMAC, and it is never logged.

/**
 * The header in which the platform gives the client address. The Supabase gateway appends the address
 * that connected to it to `X-Forwarded-For`, so only its right-most entry is trusted: the client writes
 * the entries on its left. https://supabase.com/docs/guides/functions/examples/rate-limiting (not
 * re-checked when written: BON-302 checks the header on the preview project).
 */
export const PLATFORM_IP_HEADER = 'X-Forwarded-For'

/** Set by the local tests only, read when `trustTestIp` is true. */
export const TEST_IP_HEADER = 'X-Demo-Test-Ip'

export interface ClientIpEnv {
  /** True on the local stack only, never on a hosted project. */
  trustTestIp: boolean
}

/** The client address of the request as written, or null when it is missing or not an address. */
export function readClientIp(request: Request, env: ClientIpEnv): string | null {
  const value = env.trustTestIp
    ? request.headers.get(TEST_IP_HEADER)
    : request.headers.get(PLATFORM_IP_HEADER)?.split(',').at(-1)
  const ip = value?.trim() ?? ''
  return normalizeIp(ip) === null ? null : ip
}

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
const GROUP = /^[0-9a-f]{1,4}$/

/** The 8 groups of an IPv6 address, or null. An IPv4 address at the end counts as 2 groups. */
function ipv6Groups(text: string): number[] | null {
  const halves = text.split('::')
  if (halves.length > 2) return null

  const parse = (half: string, last: boolean): number[] | null => {
    if (half === '') return []
    const groups: number[] = []
    const parts = half.split(':')
    for (const [index, part] of parts.entries()) {
      if (last && index === parts.length - 1 && IPV4.test(part)) {
        const [a = 0, b = 0, c = 0, d = 0] = part.split('.').map(Number)
        groups.push((a << 8) | b, (c << 8) | d)
      } else if (GROUP.test(part)) {
        groups.push(parseInt(part, 16))
      } else {
        return null
      }
    }
    return groups
  }

  if (halves.length === 1) {
    const groups = parse(text, true)
    return groups?.length === 8 ? groups : null
  }
  const head = parse(halves[0] ?? '', false)
  const tail = parse(halves[1] ?? '', true)
  if (!head || !tail || head.length + tail.length > 7) return null
  return [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail]
}

/**
 * `v4:a.b.c.d`, or `v6:` and the first 4 groups of an IPv6 address, expanded; null for anything else.
 * An IPv4-mapped IPv6 address becomes its IPv4 address, and the zone ID of an IPv6 address is dropped.
 */
export function normalizeIp(ip: string): string | null {
  if (IPV4.test(ip)) return `v4:${ip}`

  const zone = ip.indexOf('%')
  const address = (zone === -1 ? ip : ip.slice(0, zone)).toLowerCase()
  if (zone !== -1 && (zone === ip.length - 1 || !address.includes(':'))) return null

  const groups = ipv6Groups(address)
  if (!groups) return null
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high = 0, low = 0] = groups.slice(6)
    return `v4:${[high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')}`
  }
  return `v6:${groups
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, '0'))
    .join(':')}`
}

const encoder = new TextEncoder()

/** HMAC-SHA-256 of a normalized address, in lowercase hex. An empty secret throws. */
export async function ipHmac(normalized: string, secret: string): Promise<string> {
  if (!secret) throw new Error('The IP secret is empty')
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(normalized)),
  )
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The HMAC of the client address of the request, or null without one: the demo is then refused. */
export async function clientIpHmac(
  request: Request,
  env: ClientIpEnv,
  secret: string,
): Promise<string | null> {
  const ip = readClientIp(request, env)
  const normalized = ip === null ? null : normalizeIp(ip)
  return normalized === null ? null : ipHmac(normalized, secret)
}
