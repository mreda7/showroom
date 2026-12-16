import { BalanceCard } from '@/components/balance-card'
import { GarageProfileForm } from '@/components/garage-profile-form'
import { LogoutButton } from '@/components/logout-button'
import { Page } from '@/components/page'
import { SubscriptionCard } from '@/components/subscription-card'
import { VehicleList } from '@/components/vehicle-list'

export function VehiclesPage() {
  return (
    <Page title="Mes véhicules">
      <BalanceCard />
      <VehicleList />
      <GarageProfileForm />
      <SubscriptionCard />
      <LogoutButton className="mt-8" />
    </Page>
  )
}
