import { useEffect, useState } from 'react'
import { Outlet, ScrollRestoration } from 'react-router'

import { offersGoogle } from '@/lib/google'
import type { PendingEmail, PublicContext } from '@/lib/public-context'
import { readAuthSettings } from '@/lib/supabase'

/** Layout of the pages without tabs, open to a visitor. It remembers the address between them. */
export function PublicLayout() {
  const [pendingEmail, setPendingEmail] = useState<PendingEmail>({})
  const [isGoogleOffered, setIsGoogleOffered] = useState(false)

  // Here rather than on the forms: on the usual way in, the button is there from the start.
  useEffect(() => {
    void offersGoogle(readAuthSettings).then(setIsGoogleOffered)
  }, [])

  return (
    <div className="flex min-h-dvh flex-col">
      <Outlet
        context={{ pendingEmail, setPendingEmail, isGoogleOffered } satisfies PublicContext}
      />
      <ScrollRestoration />
    </div>
  )
}
