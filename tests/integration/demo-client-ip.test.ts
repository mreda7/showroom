import { describe, expect, test } from 'vitest'

import {
  clientIpHmac,
  ipHmac,
  normalizeIp,
  PLATFORM_IP_HEADER,
  readClientIp,
} from '../../supabase/functions/demo-preview/client-ip.ts'

// A local-only test value, not a secret of any environment.
const SECRET = 'local-only-demo-ip-secret' // gitleaks:allow

const PLATFORM_VALUE = '198.51.100.23'

const request = (headers: Record<string, string>) =>
  new Request('https://functions.example.test/demo-preview', { method: 'POST', headers })

/** The HMAC of an address as the demo stores it, or null when it is not an address. */
async function hmacOf(ip: string): Promise<string | null> {
  const normalized = normalizeIp(ip)
  return normalized === null ? null : ipHmac(normalized, SECRET)
}

describe('readClientIp', () => {
  test('reads the platform value, never the left-most X-Forwarded-For entry', () => {
    const forged = request({ 'X-Forwarded-For': `203.0.113.7, ${PLATFORM_VALUE}` })

    expect(readClientIp(forged, { trustTestIp: false })).toBe(PLATFORM_VALUE)
  })

  test('ignores a forged X-Demo-Test-Ip when the test header is not trusted', () => {
    const forged = request({
      'X-Demo-Test-Ip': '203.0.113.7',
      [PLATFORM_IP_HEADER]: PLATFORM_VALUE,
    })

    expect(readClientIp(forged, { trustTestIp: false })).toBe(PLATFORM_VALUE)
  })

  test('reads X-Demo-Test-Ip when the test header is trusted', () => {
    const local = request({
      'X-Demo-Test-Ip': '203.0.113.7',
      [PLATFORM_IP_HEADER]: PLATFORM_VALUE,
    })

    expect(readClientIp(local, { trustTestIp: true })).toBe('203.0.113.7')
  })

  test.each<[string, Record<string, string>]>([
    ['no header', {}],
    ['an empty header', { [PLATFORM_IP_HEADER]: '' }],
    ['a value that is not an address', { [PLATFORM_IP_HEADER]: 'unknown' }],
    ['an address followed by an empty entry', { [PLATFORM_IP_HEADER]: `${PLATFORM_VALUE}, ` }],
  ])('is null with %s', (_, headers) => {
    expect(readClientIp(request(headers), { trustTestIp: false })).toBeNull()
  })
})

describe('normalizeIp', () => {
  test.each<[string, string | null]>([
    ['192.0.2.1', 'v4:192.0.2.1'],
    ['0.0.0.0', 'v4:0.0.0.0'],
    ['255.255.255.255', 'v4:255.255.255.255'],
    ['192.0.2.01', null],
    ['192.000.2.1', null],
    ['256.0.2.1', null],
    ['192.0.2', null],
    ['192.0.2.1.5', null],
    ['::ffff:192.0.2.1', 'v4:192.0.2.1'],
    ['::FFFF:c000:0201', 'v4:192.0.2.1'],
    ['0:0:0:0:0:ffff:192.0.2.1', 'v4:192.0.2.1'],
    ['2001:db8:1:2:aaaa::1', 'v6:2001:0db8:0001:0002'],
    ['2001:0DB8:0001:0002:aaaa:0000:0000:0001', 'v6:2001:0db8:0001:0002'],
    ['2001:db8::', 'v6:2001:0db8:0000:0000'],
    ['::1', 'v6:0000:0000:0000:0000'],
    ['fe80::1%eth0', 'v6:fe80:0000:0000:0000'],
    ['64:ff9b::192.0.2.1', 'v6:0064:ff9b:0000:0000'],
    ['fe80::1%', null],
    ['192.0.2.1%eth0', null],
    ['2001:db8::1::2', null],
    ['2001:db8:1:2:3:4:5:6:7', null],
    ['2001:db8:1:2:3:4:5', null],
    ['2001:db8:12345::1', null],
    ['2001:db8:g::1', null],
    ['[2001:db8::1]', null],
    ['::ffff:192.0.2.01', null],
    ['', null],
    ['localhost', null],
    [' 192.0.2.1', null],
  ])('%j gives %j', (ip, expected) => {
    expect(normalizeIp(ip)).toBe(expected)
  })
})

describe('ipHmac', () => {
  test('is HMAC-SHA-256 in lowercase hex', async () => {
    // RFC 4231, test case 2.
    expect(await ipHmac('what do ya want for nothing?', 'Jefe')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )
  })

  test('an empty secret throws', async () => {
    await expect(ipHmac('v4:192.0.2.1', '')).rejects.toThrow()
  })

  test('two addresses of one IPv6 /64 give the same HMAC, another /64 another one', async () => {
    const first = await hmacOf('2001:db8:1:2:aaaa::1')

    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(await hmacOf('2001:db8:1:2:bbbb::9')).toBe(first)
    expect(await hmacOf('2001:db8:1:3::1')).not.toBe(first)
  })

  test('an IPv4-mapped IPv6 address gives the HMAC of the IPv4 address', async () => {
    expect(await hmacOf('::ffff:192.0.2.1')).toBe(await hmacOf('192.0.2.1'))
  })

  test('IPv4 and IPv6 never share an HMAC, and the secret changes it', async () => {
    expect(await hmacOf('192.0.2.1')).not.toBe(await hmacOf('2001:db8:1:2::1'))
    expect(await ipHmac('v4:192.0.2.1', 'another-secret')).not.toBe(await hmacOf('192.0.2.1'))
  })
})

describe('clientIpHmac', () => {
  test('gives the HMAC of the platform value', async () => {
    const forged = request({ 'X-Forwarded-For': `203.0.113.7, ${PLATFORM_VALUE}` })

    expect(await clientIpHmac(forged, { trustTestIp: false }, SECRET)).toBe(
      await hmacOf(PLATFORM_VALUE),
    )
  })

  test('is null without a client address', async () => {
    expect(await clientIpHmac(request({}), { trustTestIp: false }, SECRET)).toBeNull()
  })
})
