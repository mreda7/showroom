import type { ReactNode } from 'react'
import { Navigate } from 'react-router'

import { Loading } from '@/components/loading'
import { useSession } from '@/lib/session'

/** Sends a signed-in user to the application. Draws nothing of the page before it knows. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const session = useSession()

  if (session === 'loading') return <Loading />
  return session === 'signed in' ? <Navigate to="/vehicules/nouveau" replace /> : children
}
