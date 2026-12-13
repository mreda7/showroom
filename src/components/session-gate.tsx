import { Navigate, Outlet, useLocation, useMatches } from 'react-router'

import { Loading } from '@/components/loading'
import { PUBLIC, useSession } from '@/lib/session'

const NEW_PASSWORD = '/nouveau-mot-de-passe'

/**
 * Around every page: a route without `handle: PUBLIC` needs a session, and an unfinished recovery
 * only shows the new password form. For comfort only: row level security protects the data.
 */
export function SessionGate() {
  const session = useSession()
  const { pathname } = useLocation()
  const isPublic = useMatches().at(-1)?.handle === PUBLIC

  if (session === 'recovering' && pathname !== NEW_PASSWORD) {
    return <Navigate to={NEW_PASSWORD} replace />
  }
  if (isPublic) return <Outlet />
  if (session === 'loading') return <Loading />
  return session === 'signed out' ? <Navigate to="/connexion" replace /> : <Outlet />
}
