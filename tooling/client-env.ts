import type { Plugin } from 'vite'

import { findEnvironmentProblems } from './environments.ts'

/** Variables that may reach the browser. Everything in them is public. */
export const ALLOWED_CLIENT_VARIABLES = [
  'VITE_SUPABASE_URL',
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_SENTRY_DSN',
  'VITE_APP_ENV',
]

/** Constants that Vite adds to `import.meta.env` by itself. */
const VITE_CONSTANTS = ['BASE_URL', 'MODE', 'DEV', 'PROD']

const ENVIRONMENTS = ['local', 'preview', 'production']

/** Legacy Supabase keys are JSON Web Tokens whose payload holds the role. Only `anon` is public. */
function holdsPrivilegedToken(value: string): boolean {
  const tokens = value.matchAll(/[\w-]+\.([\w-]+)\.[\w-]+/g)
  return [...tokens].some(([, payload = '']) => {
    try {
      const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString())
      if (typeof claims !== 'object' || claims === null || !('role' in claims)) return false
      return claims.role !== 'anon'
    } catch {
      return false
    }
  })
}

/** One message per unsafe variable. A message never holds the value: build logs are public. */
export function findClientEnvProblems(env: Record<string, unknown>): string[] {
  return Object.entries(env).flatMap(([name, value]) => {
    if (VITE_CONSTANTS.includes(name)) return []
    if (!ALLOWED_CLIENT_VARIABLES.includes(name)) {
      return [`${name} is not in the allow-list of tooling/client-env.ts`]
    }
    if (
      typeof value === 'string' &&
      (value.includes('sb_secret_') || holdsPrivilegedToken(value))
    ) {
      return [`${name} holds a secret key`]
    }
    // The old form of a DSN, `https://public:secret@host/1`.
    if (name === 'VITE_SENTRY_DSN' && typeof value === 'string' && URL.parse(value)?.password) {
      return [`${name} holds a password`]
    }
    if (name === 'VITE_APP_ENV' && value && !ENVIRONMENTS.includes(String(value))) {
      return [`${name} is not local, preview or production`]
    }
    return []
  })
}

/** Stops the build when a client variable is private, or belongs to another environment. */
export function clientEnvCheck(): Plugin {
  return {
    name: 'client-env-check',
    apply: 'build',
    // Vercel adds its own VITE_VERCEL_* variables to every build, commit author included. The
    // application uses none: drop them here, before Vite reads the environment.
    config() {
      for (const name of Object.keys(process.env)) {
        if (name.startsWith('VITE_VERCEL_')) Reflect.deleteProperty(process.env, name)
      }
    },
    configResolved(config) {
      const problems = [
        ...findClientEnvProblems(config.env),
        ...findEnvironmentProblems(config.env, process.env.VERCEL_ENV),
      ]
      if (problems.length > 0) {
        throw new Error(`Unsafe client variables:\n- ${problems.join('\n- ')}`)
      }
    },
  }
}
