import { useCallback, useEffect, useState } from 'react'

import { reportError } from '@/lib/monitoring'
import { readSubscription, type Subscription } from '@/lib/subscription'
import { supabase } from '@/lib/supabase'

/** Undefined while it is read. */
export type SubscriptionRead = Subscription | null | 'unreadable' | undefined

/**
 * The subscription of the signed-in user, read once per screen. Read again by `reload`, and when the
 * browser shows the page again from its history (back from the Stripe portal).
 */
export function useSubscription(): { subscription: SubscriptionRead; reload: () => void } {
  const [subscription, setSubscription] = useState<SubscriptionRead>()
  const [attempt, setAttempt] = useState(0)

  const reload = useCallback(() => {
    setSubscription(undefined)
    setAttempt((count) => count + 1)
  }, [])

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
      if (event.persisted) reload()
    }
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('pageshow', restored)
    }
  }, [reload])

  return { subscription, reload }
}
