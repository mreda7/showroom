import { Camera, Car, type LucideIcon } from 'lucide-react'
import { NavLink, Outlet, ScrollRestoration } from 'react-router'

const TABS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: '/vehicules/nouveau', label: 'Nouveau véhicule', icon: Camera },
  { to: '/vehicules', label: 'Mes véhicules & profil', icon: Car },
]

/** Layout of the pages with tabs. The bar is sticky, not fixed: it keeps its place in the page,
 * so the end of the content always stops above it. */
export function AppShell() {
  return (
    <div className="flex min-h-dvh flex-col">
      <Outlet />
      <nav
        aria-label="Navigation principale"
        className="sticky bottom-0 flex min-h-(--tab-bar-height) border-t bg-background pb-[env(safe-area-inset-bottom,0px)]"
      >
        <ul className="column flex">
          {TABS.map(({ to, label, icon: Icon }) => (
            <li key={to} className="flex flex-1">
              <NavLink
                to={to}
                end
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
