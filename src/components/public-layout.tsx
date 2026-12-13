import { useState } from 'react'
import { Outlet, ScrollRestoration } from 'react-router'

import type { PendingEmail, PublicContext } from '@/lib/pending-email'

/** Layout of the pages without tabs, open to a visitor. It remembers the address between them. */
export function PublicLayout() {
  const [pendingEmail, setPendingEmail] = useState<PendingEmail>({})

  return (
    <div className="flex min-h-dvh flex-col">
      <Outlet context={{ pendingEmail, setPendingEmail } satisfies PublicContext} />
      <ScrollRestoration />
    </div>
  )
}
