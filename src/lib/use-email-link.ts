import { useLayoutEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import type { Answer } from '@/lib/account'
import { explain } from '@/lib/account-messages'
import { readEmailLink, type LinkType } from '@/lib/email-link'

interface LinkState {
  hash: string
  status: 'ready' | 'pending' | 'accepted' | 'refused'
  /** The link may still work. */
  error?: string
}

/** The link of an email: opening it consumes nothing, `consume` uses its token. */
export function useEmailLink(type: LinkType, consume: (tokenHash: string) => Promise<Answer>) {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [link, setLink] = useState<LinkState>({ hash, status: 'ready' })

  // Another link, opened while this page is on screen.
  if (hash && hash !== link.hash) setLink({ hash, status: 'ready' })

  // The token leaves the address, and so the history, before anything else.
  useLayoutEffect(() => {
    if (hash) void navigate({ hash: '' }, { replace: true })
  }, [hash, navigate])

  const token = readEmailLink(link.hash, type)

  /** Tells whether the server accepted the link. */
  async function open(): Promise<boolean> {
    if (!token || link.status === 'pending') return false
    setLink({ hash: link.hash, status: 'pending' })
    const answer = await consume(token)
    const next: LinkState =
      answer.result === 'accepted'
        ? { hash: link.hash, status: 'accepted' }
        : answer.result === 'invalid_link'
          ? { hash: link.hash, status: 'refused' }
          : { hash: link.hash, status: 'ready', error: explain(answer) }
    // Unless another link replaced this one.
    setLink((current) => (current.hash === link.hash ? next : current))
    return answer.result === 'accepted'
  }

  return { status: token ? link.status : ('refused' as const), error: link.error, open }
}
