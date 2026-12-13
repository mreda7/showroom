import { Navigate, useLocation } from 'react-router'

import { GuestOnly } from '@/components/guest-only'
import { readEmailLink } from '@/lib/email-link'
import { WelcomePage } from '@/pages/welcome'

/** The auth server opens `/` when the address asked for in the email is not allowed. */
export function HomePage() {
  const { hash } = useLocation()

  if (readEmailLink(hash, 'email')) {
    return <Navigate to={{ pathname: '/confirmation', hash }} replace />
  }
  if (readEmailLink(hash, 'recovery')) {
    return <Navigate to={{ pathname: '/nouveau-mot-de-passe', hash }} replace />
  }
  return (
    <GuestOnly>
      <WelcomePage />
    </GuestOnly>
  )
}
