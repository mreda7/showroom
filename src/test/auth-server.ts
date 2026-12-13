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

/** Stands for the auth server: the real client runs, only the network is replaced. */
export function startAuthServer() {
  requests.length = 0
  signOuts.length = 0
  let answer: Answer = { status: 200, body: {} }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const path = url.pathname.replace('/auth/v1', '')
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
    if (answer === 'pending') return new Promise<Response>(() => undefined)
    if (answer === 'offline') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(answer.body), { status: answer.status })
  })
  return {
    answer: (next: Answer) => {
      answer = next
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
