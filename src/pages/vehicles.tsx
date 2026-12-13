import { useState } from 'react'

import { Page } from '@/components/page'
import { RequestButton } from '@/components/request-button'
import { closeSession } from '@/lib/stored-session'

export function VehiclesPage() {
  const [pending, setPending] = useState(false)

  return (
    <Page title="Mes véhicules">
      <p className="text-muted-foreground">Bientôt disponible.</p>
      <RequestButton
        variant="outline"
        className="mt-8"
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
    </Page>
  )
}
