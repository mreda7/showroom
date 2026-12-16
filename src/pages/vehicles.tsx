import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { BalanceCard } from '@/components/balance-card'
import { DeleteAccountButton } from '@/components/delete-account-button'
import type { DeletedState } from '@/components/delete-vehicle-button'
import { GarageProfileForm } from '@/components/garage-profile-form'
import { LogoutButton } from '@/components/logout-button'
import { Page } from '@/components/page'
import { SubscriptionCard } from '@/components/subscription-card'
import { VehicleList } from '@/components/vehicle-list'
import { useSubscription } from '@/lib/use-subscription'

export function VehiclesPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const state = location.state as Partial<DeletedState> | null
  const { subscription, reload } = useSubscription()
  const isPortalReturn = new URLSearchParams(location.search).has('portail')

  // The simulated portal comes back with `?portail=simule`: the address becomes the list again.
  useEffect(() => {
    if (isPortalReturn) void navigate('/vehicules', { replace: true, state })
  }, [isPortalReturn, navigate, state])

  return (
    <Page title="Mes véhicules">
      {state?.vehicleDeleted && (
        <p role="status" className="rounded-xl border p-4 text-sm">
          Véhicule supprimé.
        </p>
      )}
      <BalanceCard subscription={subscription} />
      <VehicleList />
      <GarageProfileForm />
      <SubscriptionCard subscription={subscription} reload={reload} />
      <LogoutButton className="mt-8" />
      <DeleteAccountButton />
    </Page>
  )
}
