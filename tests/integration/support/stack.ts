import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export interface LocalStack {
  apiUrl: string
  dbUrl: string
  publishableKey: string
  secretKey: string
  /** Absent when the stack was started without it. */
  mailboxUrl?: string
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']

/** Throws unless the URL points to this machine. The message omits the URL: it may hold a password. */
export function assertLocalUrl(name: string, value: string): void {
  const url = URL.canParse(value) ? new URL(value) : undefined
  // The PostgreSQL driver lets a `host` parameter replace the host of the URL.
  if (!url || !LOCAL_HOSTS.includes(url.hostname) || url.searchParams.has('host')) {
    throw new Error(`${name} is not a local URL: the tests only run on a local stack`)
  }
}

/**
 * The URLs and keys of the running stack. A hosted Supabase URL in the shell stops the run, even
 * though the tests would not use it: whoever set it may expect them to.
 */
export function resolveLocalStack(
  shell: Record<string, string | undefined>,
  readStatus: () => Record<string, unknown>,
): LocalStack {
  for (const [name, value] of Object.entries(shell)) {
    if (value && /SUPABASE.*URL$/.test(name)) assertLocalUrl(name, value)
  }

  const status = readStatus()
  const read = (name: string): string => {
    const value = status[name]
    if (typeof value !== 'string' || !value) {
      throw new Error(`The local Supabase stack does not report ${name}`)
    }
    return value
  }
  const readUrl = (name: string): string => {
    const url = read(name)
    assertLocalUrl(name, url)
    return url
  }

  return {
    apiUrl: readUrl('API_URL'),
    dbUrl: readUrl('DB_URL'),
    publishableKey: read('PUBLISHABLE_KEY'),
    secretKey: read('SECRET_KEY'),
    ...(status.MAILPIT_URL ? { mailboxUrl: readUrl('MAILPIT_URL') } : {}),
  }
}

/** Asks the Supabase CLI, so that no key is ever committed. */
export function readSupabaseStatus(): Record<string, unknown> {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  try {
    const output = execFileSync('pnpm', ['exec', 'supabase', 'status', '--output-format', 'json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return JSON.parse(output) as Record<string, unknown>
  } catch {
    // The original error holds the output of the command, so the keys.
    throw new Error('The local Supabase stack is not running: run `pnpm db:start` first')
  }
}
