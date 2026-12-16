import { useLocation } from 'react-router'

import { BalanceCard } from '@/components/balance-card'
import { DeleteAccountButton } from '@/components/delete-account-button'
import type { DeletedState } from '@/components/delete-vehicle-button'
import { GarageProfileForm } from '@/components/garage-profile-form'
import { LogoutButton } from '@/components/logout-button'
import { Page } from '@/components/page'
import { SubscriptionCard } from '@/components/subscription-card'
import { VehicleList } from '@/components/vehicle-list'

export function VehiclesPage() {
  const state = useLocation().state as Partial<DeletedState> | null

  return (
    <Page title="Mes véhicules">
      {state?.vehicleDeleted && (
        <p role="status" className="rounded-xl border p-4 text-sm">
          Véhicule supprimé.
        </p>
      )}
      <BalanceCard />
      <VehicleList />
      <GarageProfileForm />
      <SubscriptionCard />
      <LogoutButton className="mt-8" />
      <DeleteAccountButton />
    </Page>
  )
}
