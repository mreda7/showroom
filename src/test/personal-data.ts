/** Fictitious personal data. The token is built at run time, so that the secret scan never sees one. */
const encode = (value: object) =>
  btoa(JSON.stringify(value)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_')

export const EMAIL = 'jean.dupont@example.test'
export const PHONE = '06 39 98 12 34'
export const PLATE = 'AB-123-CD'
export const JWT = [
  encode({ alg: 'HS256' }),
  encode({ sub: 'fictitious-user', role: 'authenticated' }),
  'c2lnbmF0dXJl',
].join('.')
export const SIGNED_URL = `https://project.example.test/storage/v1/object/sign/vehicles/garage-42/front-view.jpg?token=${JWT}`
export const RECOVERY_LINKS = [
  'https://app.example.test/mot-de-passe#access_token=opaque-access&type=recovery',
  'https://app.example.test/mot-de-passe?code=opaque-code',
  'https://app.example.test/mot-de-passe?token_hash=opaque-hash',
]

export const PERSONAL_TEXT = [EMAIL, PHONE, PLATE, JWT, SIGNED_URL, ...RECOVERY_LINKS].join(' , ')

/** What must never be found in anything that leaves the browser. */
export const FORBIDDEN = [
  EMAIL,
  encodeURIComponent(EMAIL),
  'dupont',
  PHONE,
  PLATE,
  JWT,
  'garage-42',
  'front-view',
  'opaque-access',
  'opaque-code',
  'opaque-hash',
  'token=',
]
