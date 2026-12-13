import { useEffect, useState, type ReactNode } from 'react'

import { SessionContext, type SessionState } from '@/lib/session'
import {
  endRecovery,
  hasStoredSession,
  isRecovering,
  onSessionForgotten,
  startRecovery,
} from '@/lib/stored-session'
import { supabase } from '@/lib/supabase'

/** What can be shown before the client answers. */
function readFirstState(): SessionState {
  if (!hasStoredSession()) return 'loading'
  if (isRecovering()) return 'recovering'
  // The client would first try for half a minute to renew a session that has expired.
  return navigator.onLine ? 'loading' : 'signed in'
}

/** Follows the session of the browser, changes from another tab included. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(readFirstState)

  useEffect(() => {
    // The client first sends the stored session, or none.
    const { data } = supabase.auth.onAuthStateChange((event, current) => {
      // Without network, the client sends no session, but keeps the one that it could not renew.
      const isSignedIn = current !== null || hasStoredSession()
      if (event === 'PASSWORD_RECOVERY') startRecovery()
      // During a recovery, the only change of the user is the new password.
      else if (event === 'USER_UPDATED' || !isSignedIn) endRecovery()
      setSession(!isSignedIn ? 'signed out' : isRecovering() ? 'recovering' : 'signed in')
    })
    const stopListening = onSessionForgotten(() => {
      endRecovery()
      setSession('signed out')
    })
    return () => {
      stopListening()
      data.subscription.unsubscribe()
    }
  }, [])

  return <SessionContext value={session}>{children}</SessionContext>
}
