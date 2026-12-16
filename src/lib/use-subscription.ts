import { useCallback, useEffect, useState } from 'react'

import { reportError } from '@/lib/monitoring'
import { readSubscription, type Subscription } from '@/lib/subscription'
import { supabase } from '@/lib/supabase'

/** Undefined while it is read. */
export type SubscriptionRead = Subscription | null | 'unreadable' | undefined

/**
 * The subscription of the signed-in user, read once per screen. `reload` reads it again from the
 * loading state; `refresh` keeps what is shown until the answer. The page refreshes it when the
 * browser shows it again from its history (back from the Stripe portal).
 */
export function useSubscription(): {
  subscription: SubscriptionRead
  reload: () => void
  refresh: () => void
} {
  const [subscription, setSubscription] = useState<SubscriptionRead>()
  const [attempt, setAttempt] = useState(0)

  const refresh = useCallback(() => {
    setAttempt((count) => count + 1)
  }, [])
  const reload = useCallback(() => {
    setSubscription(undefined)
    refresh()
  }, [refresh])

  useEffect(() => {
    let isCurrent = true
    void readSubscription(supabase, (detail) => {
      // The status and the code only: never the plan or the date.
      reportError(new Error(`Unreadable subscription: ${detail}`))
    })
      .catch(() => 'unreadable' as const)
      .then((read) => {
        if (isCurrent) setSubscription(read === 'network' ? 'unreadable' : read)
      })
    return () => {
      isCurrent = false
    }
  }, [attempt])

  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) refresh()
    }
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('pageshow', restored)
    }
  }, [refresh])

  return { subscription, reload, refresh }
}
