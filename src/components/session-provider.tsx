import { useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'

import {
  FirstLocationContext,
  SessionContext,
  UserIdContext,
  type SessionState,
} from '@/lib/session'
import {
  endRecovery,
  hasStoredSession,
  isRecovering,
  onSessionForgotten,
  readStoredUserId,
  startRecovery,
} from '@/lib/stored-session'
import { supabase } from '@/lib/supabase'
import { clearDraft } from '@/lib/vehicle-draft'

/** What can be shown before the client answers. */
function readFirstState(): SessionState {
  if (!hasStoredSession()) return 'loading'
  if (isRecovering(readStoredUserId())) return 'recovering'
  // The client would first try for half a minute to renew a session that has expired.
  return navigator.onLine ? 'loading' : 'signed in'
}

/** Follows the session of the browser, changes from another tab included. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(readFirstState)
  const [firstLocation] = useState(useLocation())
  const [userId, setUserId] = useState(readStoredUserId)

  useEffect(() => {
    // The client first sends the stored session, or none.
    const { data } = supabase.auth.onAuthStateChange((event, current) => {
      // Without network, the client sends no session, but keeps the one that it could not renew.
      const isSignedIn = current !== null || hasStoredSession()
      const user = readStoredUserId() ?? current?.user.id
      // The next user of this tab must not find the vehicle of this one.
      if (event === 'SIGNED_OUT') clearDraft()
      if (event === 'PASSWORD_RECOVERY' && current) startRecovery(current.user.id)
      // During a recovery, the only change of the user is the new password. The session of another
      // account ends it too: the one of the recovery is gone.
      else if (event === 'USER_UPDATED' || !isSignedIn || !isRecovering(user)) endRecovery()
      setUserId(user)
      setSession(!isSignedIn ? 'signed out' : isRecovering(user) ? 'recovering' : 'signed in')
    })
    const stopListening = onSessionForgotten(() => {
      clearDraft()
      endRecovery()
      setUserId(undefined)
      setSession('signed out')
    })
    return () => {
      stopListening()
      data.subscription.unsubscribe()
    }
  }, [])

  return (
    <UserIdContext value={userId}>
      <FirstLocationContext value={firstLocation}>
        <SessionContext value={session}>{children}</SessionContext>
      </FirstLocationContext>
    </UserIdContext>
  )
}
