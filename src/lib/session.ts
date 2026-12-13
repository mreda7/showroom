import { createContext, useContext } from 'react'

/** `recovering`: the user opened a recovery link, and has not chosen the new password yet. */
export type SessionState = 'loading' | 'signed out' | 'signed in' | 'recovering'

export const SessionContext = createContext<SessionState>('loading')

/** `handle` of a route that a visitor may open. */
export const PUBLIC = { public: true }

export const useSession = () => useContext(SessionContext)
