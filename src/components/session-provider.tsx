import { useEffect, useState, type ReactNode } from 'react'

import { SessionContext, type SessionState } from '@/lib/session'
import { supabase } from '@/lib/supabase'

/** Follows the session of the browser, changes from another tab included. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>('loading')

  useEffect(() => {
    // The client first sends the stored session, or none.
    const { data } = supabase.auth.onAuthStateChange((_event, current) => {
      setSession(current ? 'signed in' : 'signed out')
    })
    return () => {
      data.subscription.unsubscribe()
    }
  }, [])

  return <SessionContext value={session}>{children}</SessionContext>
}
