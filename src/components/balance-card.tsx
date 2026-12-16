import { useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { isTrial, readBalance, type Credits } from '@/lib/credits'
import { reportError } from '@/lib/monitoring'
import { supabase } from '@/lib/supabase'

/** The packs left to the signed-in user. */
export function BalanceCard() {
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

  return (
    <section
      aria-labelledby={headingId}
      className="mt-4 space-y-2 rounded-xl bg-primary p-5 text-primary-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-bold">
          Packs restants
        </h2>
        {typeof credits === 'object' && isTrial(credits) && (
          <span className="rounded-full bg-primary-foreground px-3 py-1 text-xs font-bold text-primary">
            Essai gratuit
          </span>
        )}
      </div>
      {credits === undefined && (
        <>
          <p aria-hidden="true" className="text-4xl font-bold">
            —
          </p>
          <p role="status" className="sr-only">
            Chargement…
          </p>
        </>
      )}
      {typeof credits === 'object' && <p className="text-4xl font-bold">{credits.balance}</p>}
      {credits === 'unreadable' && (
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
