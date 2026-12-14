import { useState } from 'react'

import { RequestButton } from '@/components/request-button'
import { closeSession } from '@/lib/stored-session'

interface LogoutButtonProps {
  className?: string
  disabled?: boolean
}

export function LogoutButton(props: LogoutButtonProps) {
  const [pending, setPending] = useState(false)

  return (
    <RequestButton
      {...props}
      type="button"
      variant="outline"
      pending={pending}
      pendingText="Déconnexion en cours…"
      onClick={() => {
        setPending(true)
        // `SessionGate` then opens the login page.
        void closeSession()
      }}
    >
      Se déconnecter
    </RequestButton>
  )
}
