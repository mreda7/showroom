import { useEffect } from 'react'
import { Navigate, useLocation } from 'react-router'

import type { AccountDeletedState } from '@/components/delete-account-button'
import { GuestOnly } from '@/components/guest-only'
import { Loading } from '@/components/loading'
import { logOut } from '@/lib/account'
import { readEmailLink } from '@/lib/email-link'
import { explainGoogleReturn } from '@/lib/google'
import { useSession } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { WelcomePage } from '@/pages/welcome'

const DELETED = 'Votre compte a été supprimé.'

/** The auth server opens `/` when the address asked for is not allowed, or is lost. */
export function HomePage() {
  const location = useLocation()
  const session = useSession()
  const { hash, search } = location
  const state = location.state as Partial<AccountDeletedState> | null
  const isDeleted = state?.accountDeleted === true
  const mustSignOut = isDeleted && session === 'signed in'

  // Here rather than on the page of the deletion: this page is public, so the end of the session
  // does not open the login page.
  useEffect(() => {
    if (mustSignOut) void logOut(supabase)
  }, [mustSignOut])

  if (readEmailLink(hash, 'email')) {
    return <Navigate to={{ pathname: '/confirmation', hash }} replace />
  }
  if (readEmailLink(hash, 'recovery')) {
    return <Navigate to={{ pathname: '/nouveau-mot-de-passe', hash }} replace />
  }
  if (explainGoogleReturn(location)) {
    return <Navigate to={{ pathname: '/connexion', search, hash }} replace />
  }
  if (isDeleted) {
    return session === 'signed out' ? <WelcomePage notice={DELETED} /> : <Loading />
  }
  return (
    <GuestOnly>
      <WelcomePage />
    </GuestOnly>
  )
}
