import { useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { isTrial, readBalance, type Credits } from '@/lib/credits'
import { reportError } from '@/lib/monitoring'
import { supabase } from '@/lib/supabase'
import type { SubscriptionRead } from '@/lib/use-subscription'

/**
 * The packs left to the signed-in user. The balance shows once the subscription is read too: a
 * subscriber is never on trial, even with only trial credits left.
 */
export function BalanceCard({ subscription }: { subscription: SubscriptionRead }) {
  const headingId = useId()
  const [credits, setCredits] = useState<Credits | 'unreadable'>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let isCurrent = true
    void readBalance(supabase, (detail) => {
      reportError(new Error(`Unreadable balance: ${detail}`))
    })
      .catch(() => 'unreadable' as const)
      .then((read) => {
        if (isCurrent) setCredits(read === 'network' ? 'unreadable' : read)
      })
    return () => {
      isCurrent = false
    }
  }, [attempt])

  const shown = subscription === undefined ? undefined : credits
  // An unreadable subscription may be a paid one: no badge.
  const isOnTrial = typeof shown === 'object' && isTrial(shown) && subscription === null

  return (
    <section
      aria-labelledby={headingId}
      className="mt-4 space-y-2 rounded-xl bg-primary p-5 text-primary-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-bold">
          Packs restants
        </h2>
        {isOnTrial && (
          <span className="rounded-full bg-primary-foreground px-3 py-1 text-xs font-bold text-primary">
            Essai gratuit
          </span>
        )}
      </div>
      {shown === undefined && (
        <>
          <p aria-hidden="true" className="text-4xl font-bold">
            —
          </p>
          <p role="status" className="sr-only">
            Chargement…
          </p>
        </>
      )}
      {typeof shown === 'object' && <p className="text-4xl font-bold">{shown.balance}</p>}
      {shown === 'unreadable' && (
        <div className="space-y-3">
          <p role="alert">Solde indisponible.</p>
          <Button
            type="button"
            variant="secondary"
            size="card"
            onClick={() => {
              setCredits(undefined)
              setAttempt((count) => count + 1)
            }}
          >
            Réessayer
          </Button>
        </div>
      )}
    </section>
  )
}
