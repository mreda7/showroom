import { Navigate, useLocation } from 'react-router'

import { GuestOnly } from '@/components/guest-only'
import { readEmailLink } from '@/lib/email-link'
import { explainGoogleReturn } from '@/lib/google'
import { WelcomePage } from '@/pages/welcome'

/** The auth server opens `/` when the address asked for is not allowed, or is lost. */
export function HomePage() {
  const location = useLocation()
  const { hash, search } = location

  if (readEmailLink(hash, 'email')) {
    return <Navigate to={{ pathname: '/confirmation', hash }} replace />
  }
  if (readEmailLink(hash, 'recovery')) {
    return <Navigate to={{ pathname: '/nouveau-mot-de-passe', hash }} replace />
  }
  if (explainGoogleReturn(location)) {
    return <Navigate to={{ pathname: '/connexion', search, hash }} replace />
  }
  return (
    <GuestOnly>
      <WelcomePage />
    </GuestOnly>
  )
}
