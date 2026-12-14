import { Navigate, Outlet, useLocation, useMatches } from 'react-router'

import { Loading } from '@/components/loading'
import { MarkNamedContext, PUBLIC, useSession, useUserId } from '@/lib/session'
import { useGarage } from '@/lib/use-garage'

const NEW_PASSWORD = '/nouveau-mot-de-passe'
const GARAGE_NAME = '/nom-du-garage'

/**
 * Around every page: a route without `handle: PUBLIC` needs a session and the name of the garage, and
 * an unfinished recovery only shows the new password form. For comfort only: row level security protects the data.
 */
export function SessionGate() {
  const session = useSession()
  const userId = useUserId()
  const { garage, markNamed } = useGarage(session === 'signed in' ? (userId ?? '') : undefined)
  const { pathname } = useLocation()
  const isPublic = useMatches().at(-1)?.handle === PUBLIC

  if (session === 'recovering' && pathname !== NEW_PASSWORD) {
    return <Navigate to={NEW_PASSWORD} replace />
  }
  if (isPublic) return <Outlet />
  if (session === 'loading') return <Loading />
  if (session === 'signed out') return <Navigate to="/connexion" replace />
  if (session === 'signed in' && garage === 'checking') return <Loading />
  if (garage === 'missing' && pathname !== GARAGE_NAME) {
    return <Navigate to={GARAGE_NAME} replace />
  }
  if (garage === 'named' && pathname === GARAGE_NAME) {
    return <Navigate to="/vehicules/nouveau" replace />
  }
  return (
    <MarkNamedContext value={markNamed}>
      <Outlet />
    </MarkNamedContext>
  )
}
