/** Removes personal data from what leaves the browser. Everything here works on plain strings. */

const URLS = /\b(?:https?|wss?|blob|data|file):[^\s"'<>`)\]}]+/gi
/** A value in a query or a fragment, and in any text the parameters that carry a secret. */
const PARAMETERS =
  /([?#&][\w.[\]-]+|\b(?:code|\w*token(?:_hash)?|api_?key|password|secret))=[^\s&#"'<>),;]+/gi
/**
 * A secret in an object, a header or a sentence. Between quotes, its value ends at the closing one.
 * Otherwise nothing says where it ends, so the rest of the text goes too.
 */
const SECRETS =
  /\b((?:authorization|\w*tokens?(?:_hash)?|\w*api[_-]?keys?|\w*passwords?|\w*secrets?)["'\\]*\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[filtered\]|[\s\S]+)/gi
const JWTS = /\beyJ[\w-]+(?:\.[\w-]*)*/g
const UUIDS = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi
/** Bounded on purpose: a long text without any `@` must stay fast to read. */
const EMAILS = /[^\s@"'<>(),;:=/?&#]{1,64}(?:@|%40)[^\s@"'<>(),;:=/?&#]{1,255}/gi
/** French numbers, then any other number in the international format. */
const PHONES =
  /(?<!\d)(?:(?:(?:\+|%2B|00)33[\s.-]*(?:\(0\)[\s.-]*)?|0)[1-9](?:(?:[\s.-]{0,2}\d{2}){4}|(?:\/\d{2}){4})|\+\d(?:[\s.-]?\d){7,14})(?!\d)/gi
/** Current plates (AB-123-CD), then the ones from before 2009 (1234 AB 75), in any case. */
const PLATES = /(?<![\p{L}\d])([a-z]{2})([\s._-]{0,2})\d{3}[\s._-]{0,2}([a-z]{2})(?![\p{L}\d])/giu
const OLD_PLATES =
  /(?<![\p{L}\d])\d{1,4}([\s-]?)([a-z]{2,3})([\s-]?)(?:\d{2}|2[ab]|97\d)(?![\p{L}\d])/giu

/** "de 120 km" and "3 sur 10" have the shape of a plate. */
const SHORT_WORD = /^(?:de|du|et|en|un|le|la|au|ou|sur|par|of|to|at|in|is|by)$/i
const UNIT = /^(?:km|kg|ch|cv|kw|cm|mm|ms|go|mo|ko)$/

/** A text may have been encoded again by each layer it went through. */
const MAX_DECODING = 3

/** `%20` becomes a space. What is not valid stays as it is. */
function decode(text: string): string {
  return text.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return encoded
    }
  })
}

const redactLinksAndAccounts = (text: string) =>
  text
    .replace(URLS, redactUrl)
    // First: it removes a whole value, where the next one stops at a space or a quote.
    .replace(SECRETS, '$1[filtered]')
    .replace(PARAMETERS, '$1=[filtered]')
    .replace(JWTS, '[token]')
    .replace(EMAILS, '[email]')

/** Filters a free text, such as the message of an error. */
export function redactText(text: string): string {
  // Before decoding too: a decoded space would cut an address or an account in two.
  let readable = redactLinksAndAccounts(text)
  for (let pass = 0; pass < MAX_DECODING && readable.includes('%'); pass += 1) {
    readable = redactLinksAndAccounts(decode(readable))
  }
  return readable
    .replace(UUIDS, ':id')
    .replace(PHONES, '[phone]')
    .replace(PLATES, (plate: string, start: string, separator: string, end: string) =>
      separator.trim() === '' && separator && SHORT_WORD.test(start) && UNIT.test(end)
        ? plate
        : '[plate]',
    )
    .replace(OLD_PLATES, (plate: string, before: string, letters: string, after: string) =>
      /^\s{2}$/.test(before + after) &&
      letters === letters.toLowerCase() &&
      (SHORT_WORD.test(letters) || UNIT.test(letters))
        ? plate
        : '[plate]',
    )
}

/**
 * Fixed words of the addresses of the application. Any other segment may name someone, such as
 * `jean-dupont`, so it is replaced. A new route adds its fixed words here.
 */
const APP_WORDS = new Set([
  'assets',
  'conditions',
  'conditions-de-vente',
  'confidentialite',
  'confirmation',
  'connexion',
  'essai',
  'garage',
  'garages',
  'inscription',
  'mentions-legales',
  'mot-de-passe-oublie',
  'nom-du-garage',
  'nouveau',
  'nouveau-mot-de-passe',
  'offres',
  'paiement',
  'photos',
  'vehicules',
  'verifier-email',
])
/** Supabase services, whose addresses start with `/<service>/v1/`. */
const API = /^(?:auth|functions|rest|storage)$/
/** The name of a table, a function, a bucket or an operation: the code chooses it, not the user. */
const API_WORD = /^[a-z][a-z_-]{0,39}$/
const SCRIPT_FILE = /^[\w.-]{1,100}\.(?:m?js|[jt]sx?)$/
/** In a Storage address, these words come before the name of the bucket. */
const STORAGE_WORD =
  /^(?:object|render|image|upload|resumable|sign|public|authenticated|info|list|list-v2|bucket|s3)$/

function redactSegments(segments: string[]): string[] {
  const [, service = '', version, first] = segments
  const isApi = API.test(service) && version === 'v1'
  // A row or a user comes right after the first name. Only Storage has several, up to the bucket.
  const lastName = service === 'storage' ? Infinity : first === 'rpc' ? 4 : 3
  return segments.map((segment, index) => {
    if (segment === '' || APP_WORDS.has(segment)) return segment
    if (isApi && (index < 3 || (index <= lastName && API_WORD.test(segment)))) return segment
    return ':id'
  })
}

/** Keeps the path of an address, with `:id` in place of every identifier. */
export function redactPath(address: string): string {
  const [path = ''] = address.split(/[?#]/)
  const segments = path.split('/')
  const [, service, version] = segments
  if (service === 'storage' && version === 'v1') {
    const bucket = segments.findIndex((segment, index) => index > 2 && !STORAGE_WORD.test(segment))
    if (bucket > 0) segments.length = bucket + 1
  }
  return redactSegments(segments).join('/')
}

/** `URL.parse` does the same, but Safari 17 does not have it. */
export function parseUrl(address: string, base?: string): URL | undefined {
  try {
    return new URL(address, base)
  } catch {
    return undefined
  }
}

function parseWebAddress(address: string): URL | undefined {
  const url = parseUrl(address)
  return url && /^(?:https?|wss?):$/.test(url.protocol) ? url : undefined
}

/** Keeps the origin and the filtered path: no account, query or fragment. */
export function redactUrl(address: string): string {
  const url = parseWebAddress(address)
  return url ? `${url.protocol}//${url.host}${redactPath(url.pathname)}` : '[url]'
}

/** Like `redactUrl`, and keeps the name of a script, without which a stack cannot be read. */
export function redactScriptUrl(address: string): string {
  const file = parseWebAddress(address)?.pathname.split('/').at(-1) ?? ''
  const url = redactUrl(address)
  if (!SCRIPT_FILE.test(file) || redactText(file) !== file) return url
  return url.replace(/[^/]*$/, file)
}
