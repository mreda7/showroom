import { createContext, useContext } from 'react'

export type SessionState = 'loading' | 'signed out' | 'signed in'

export const SessionContext = createContext<SessionState>('loading')

export const useSession = () => useContext(SessionContext)
