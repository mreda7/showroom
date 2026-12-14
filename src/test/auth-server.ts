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
  let heldSave: Promise<void> | undefined
  let heldRequest: Promise<Answer> | undefined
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
      if (method === 'PATCH' && heldSave) {
        await heldSave
        return respond({ status: 200, body: [{ id: 'fictitious-profile' }] })
      }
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
    if (heldRequest) {
      const held = heldRequest
      heldRequest = undefined
      return respond(await held)
    }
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
    /** The save of the name waits, until the function that it returns is called. */
    holdNextSave: () => {
      let release = () => {}
      heldSave = new Promise((resolve) => {
        release = resolve
      })
      return () => {
        release()
      }
    },
    /** The next request of the account waits for this answer, until the returned function is called. */
    holdNextRequest: (late: Answer) => {
      let release = () => {}
      heldRequest = new Promise((resolve) => {
        release = () => {
          resolve(late)
        }
      })
      return () => {
        release()
      }
    },
    acceptSignUp: () => {
      answer = { status: 200, body: USER }
    },
    acceptToken: (userId = USER.id) => {
      answer = { status: 200, body: { ...SESSION, user: { ...USER, id: userId } } }
    },
  }
}

/** The key of the client for the address of `vite.config.ts`. */
export const SESSION_KEY = 'sb-project-auth-token'

/** Another tab, or a return from Google, replaces the session without any sign-out. */
export async function replaceSession(server: ReturnType<typeof startAuthServer>, userId: string) {
  const { supabase } = await import('@/lib/supabase')
  server.acceptToken(userId)
  await supabase.auth.signInWithPassword({ email: 'other@example.test', password: 'fictitious' })
  requests.length = 0
}

export function openSession(values: Partial<typeof SESSION> = {}) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...SESSION, ...values }))
}
