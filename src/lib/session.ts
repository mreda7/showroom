import { createContext, useContext } from 'react'
import type { Location } from 'react-router'

/** `recovering`: the user opened a recovery link, and has not chosen the new password yet. */
export type SessionState = 'loading' | 'signed out' | 'signed in' | 'recovering'

export const SessionContext = createContext<SessionState>('loading')

/** `handle` of a route that a visitor may open. */
export const PUBLIC = { public: true }

/** The user of the session. Another tab can replace it at any time, without any sign-out. */
export const UserIdContext = createContext<string | undefined>(undefined)

export const useUserId = () => useContext(UserIdContext)

/** The address that the browser loaded, as the object of the router: coming back to it makes a new one. */
export const FirstLocationContext = createContext<Location | undefined>(undefined)

/** Tells `SessionGate` that the garage of this user has a name. */
export const MarkNamedContext = createContext<(userId: string) => void>(() => undefined)

export const useMarkNamed = () => useContext(MarkNamedContext)

export const useSession = () => useContext(SessionContext)
