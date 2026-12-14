import { vi } from 'vitest'

import { JWT } from '@/test/personal-data'

interface AuthRequest {
  path: string
  redirectTo: string | null
  body: Record<string, unknown>
}

/** What the browser sent to the auth server, in order. */
export const requests: AuthRequest[] = []
/** The scope of each sign-out that reached the network. */
export const signOuts: (string | null)[] = []

export const refusal = (status: number, code: string, msg = 'Refused') => ({
  status,
  body: { code: status, error_code: code, msg },
})

const USER = { id: 'fictitious-user', aud: 'authenticated', email: 'owner@example.test' }
const SESSION = {
  access_token: JWT,
  refresh_token: 'fictitious-refresh',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 4_102_444_800,
  user: USER,
}

type Answer = { status: number; body: unknown } | 'offline' | 'pending'

interface ProfileRequest {
  method: string
  query: URLSearchParams
  body?: unknown
}

/** What the browser sent about the profile of the garage, in order. */
export const profileRequests: ProfileRequest[] = []

function respond(answer: Answer): Promise<Response> {
  if (answer === 'pending') return new Promise<Response>(() => undefined)
  if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'))
  return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }))
}

const settings = (google: boolean): Answer => ({ status: 200, body: { external: { google } } })
const profile = (name: string | null): Answer => ({ status: 200, body: [{ garage_name: name }] })

/** Stands for the auth server: the real client runs, only the network is replaced. */
export function startAuthServer() {
  requests.length = 0
  signOuts.length = 0
  profileRequests.length = 0
  let answer: Answer = { status: 200, body: {} }
  let settingsAnswer = settings(false)
  let profileAnswer = profile('Garage Test')
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const path = url.pathname.replace('/auth/v1', '')
    if (path === '/settings') {
      // The gateway of Supabase refuses a request without the public key.
      const hasKey = new Headers(init?.headers).has('apikey')
      return respond(hasKey ? settingsAnswer : { status: 401, body: {} })
    }
    if (path === '/rest/v1/garage_profiles') {
      const { method = 'GET', body } = init ?? {}
      profileRequests.push({
        method,
        query: url.searchParams,
        body: body ? (JSON.parse(String(body)) as unknown) : undefined,
      })
      return respond(answer === 'offline' ? answer : profileAnswer)
    }
    if (path === '/logout') {
      if (answer === 'offline') throw new TypeError('Failed to fetch')
      signOuts.push(url.searchParams.get('scope'))
      return new Response(null, { status: 204 })
    }
    requests.push({
      path,
      redirectTo: url.searchParams.get('redirect_to'),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    })
    return respond(answer)
  })
  return {
    answer: (next: Answer) => {
      answer = next
    },
    /** Whether the Google provider of the project is on, or a broken answer. Off by default. */
    offerGoogle: (next: boolean | Answer = true) => {
      settingsAnswer = typeof next === 'boolean' ? settings(next) : next
    },
    /** The name in the profile, null when it is still to be asked, or another answer. */
    setGarage: (next: string | null | { answer: Answer }) => {
      profileAnswer = typeof next === 'object' && next ? next.answer : profile(next)
    },
    acceptSignUp: () => {
      answer = { status: 200, body: USER }
    },
    acceptToken: () => {
      answer = { status: 200, body: SESSION }
    },
  }
}

/** The key of the client for the address of `vite.config.ts`. */
export const SESSION_KEY = 'sb-project-auth-token'

export function openSession(values: Partial<typeof SESSION> = {}) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...SESSION, ...values }))
}
