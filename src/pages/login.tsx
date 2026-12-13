import { useLocation } from 'react-router'

import { PublicPage } from '@/components/public-page'

export function LoginPage() {
  const state = useLocation().state as { confirmed?: boolean } | null

  return (
    <PublicPage title="Connexion">
      <div className="mt-4 space-y-4">
        {state?.confirmed && <p role="status">Votre adresse est confirmée. Connectez-vous.</p>}
        <p className="text-muted-foreground">Bientôt disponible.</p>
      </div>
    </PublicPage>
  )
}
