import { Navigate, useLocation } from 'react-router'

import { GuestOnly } from '@/components/guest-only'
import { readConfirmationToken } from '@/lib/confirmation-link'
import { WelcomePage } from '@/pages/welcome'

/** The auth server opens `/` when the address asked for in the email is not allowed. */
export function HomePage() {
  const { hash } = useLocation()

  if (readConfirmationToken(hash))
    return <Navigate to={{ pathname: '/confirmation', hash }} replace />
  return (
    <GuestOnly>
      <WelcomePage />
    </GuestOnly>
  )
}
