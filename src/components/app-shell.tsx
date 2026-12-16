import { Camera, Car, type LucideIcon } from 'lucide-react'
import { NavLink, Outlet, ScrollRestoration, useLocation } from 'react-router'

const NEW_VEHICLE = '/vehicules/nouveau'

const TABS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: NEW_VEHICLE, label: 'Nouveau véhicule', icon: Camera },
  // Also current on a vehicle, `/vehicules/<id>`.
  { to: '/vehicules', label: 'Mes véhicules & profil', icon: Car },
]

/** Layout of the pages with tabs. The bar is fixed and the shell keeps its height free at the end,
 * so the end of the content always stops above it. Fixed, not sticky: axe then checks the bar as an
 * overlay, and no longer counts a field at the edge of the screen as a target too small. */
export function AppShell() {
  const { pathname } = useLocation()
  const isNewVehicle = pathname === NEW_VEHICLE || pathname.startsWith(`${NEW_VEHICLE}/`)

  return (
    <div className="flex min-h-dvh flex-col pb-(--tab-bar-height)">
      <Outlet />
      <nav
        aria-label="Navigation principale"
        className="fixed inset-x-0 bottom-0 flex min-h-(--tab-bar-height) border-t bg-background pb-[env(safe-area-inset-bottom,0px)]"
      >
        <ul className="column flex">
          {TABS.map(({ to, label, icon: Icon }) => (
            <li key={to} className="flex flex-1">
              <NavLink
                to={to}
                end={to === NEW_VEHICLE || isNewVehicle}
                className="flex flex-1 flex-col items-center justify-center gap-1 rounded-md text-center text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:text-primary"
              >
                <Icon aria-hidden className="size-6" />
                <span>{label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <ScrollRestoration />
    </div>
  )
}
