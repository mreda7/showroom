import type { ReactNode } from 'react'
import { Navigate } from 'react-router'

import { useSession } from '@/lib/session'

/** Sends a signed-in user to the application. Draws nothing of the page before it knows. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const session = useSession()

  if (session === 'loading') {
    return (
      <p role="status" className="column animate-appear-late py-8 text-muted-foreground">
        Chargement…
      </p>
    )
  }
  return session === 'signed in' ? <Navigate to="/vehicules/nouveau" replace /> : children
}
