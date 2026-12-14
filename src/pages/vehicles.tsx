import { LogoutButton } from '@/components/logout-button'
import { Page } from '@/components/page'

export function VehiclesPage() {
  return (
    <Page title="Mes véhicules">
      <p className="text-muted-foreground">Bientôt disponible.</p>
      <LogoutButton className="mt-8" />
    </Page>
  )
}
