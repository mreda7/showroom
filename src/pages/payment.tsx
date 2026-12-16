import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { Page } from '@/components/page'
import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/monitoring'
import { CHECKOUT_SESSION_ID, readPaymentStatus } from '@/lib/payment-status'
import { supabase } from '@/lib/supabase'

const READ_EVERY_MS = 2000
/** After this wait still pending, the reads stop until the user checks again. */
const WAIT_MS = 60_000
/** After this many failed reads in a row, the reads stop and the page offers a retry. */
const MAX_FAILURES = 3

const PENDING = 'Paiement en cours de validation'
const CONFIRMED = 'Paiement confirmé'

type Shown = 'pending' | 'slow' | 'error' | { credited: number }

/**
 * Reads the ledger entry of the Checkout session every 2 s for 60 s. `slow` once the wait is over,
 * `error` after a few failed reads in a row: both stop the reads until `retry`.
 */
function usePaymentStatus(sessionId: string): { shown: Shown; retry: () => void } {
  const [shown, setShown] = useState<Shown>('pending')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let isCurrent = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const deadline = Date.now() + WAIT_MS
    const read = async () => {
      const answer = await readPaymentStatus(supabase, sessionId, (detail) => {
        // The status and the code only: the text of the server repeats the session id.
        reportError(new Error(`Unreadable payment status: ${detail}`))
      })
      if (!isCurrent) return
      if (typeof answer === 'object') {
        setShown(answer)
        return
      }
      failures = answer === 'pending' ? 0 : failures + 1
      if (failures >= MAX_FAILURES) {
        setShown('error')
        return
      }
      if (Date.now() >= deadline) {
        setShown('slow')
        return
      }
      timer = setTimeout(() => void read(), READ_EVERY_MS)
    }
    void read()
    return () => {
      isCurrent = false
      clearTimeout(timer)
    }
  }, [sessionId, attempt])

  const retry = () => {
    setShown('pending')
    setAttempt((count) => count + 1)
  }

  return { shown, retry }
}

/** The return from Stripe Checkout. It only reads: credits come from the webhook, never from here. */
export function PaymentPage() {
  const [searchParams] = useSearchParams()
  const sessionId = searchParams.get('session_id') ?? ''
  if (!CHECKOUT_SESSION_ID.test(sessionId)) return <InvalidLink />
  return <PaymentStatus key={sessionId} sessionId={sessionId} />
}

function InvalidLink() {
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <Page title="Paiement" headingRef={heading}>
      <p className="mb-6 text-muted-foreground">Lien de paiement invalide.</p>
      <Button asChild size="card">
        <Link to="/offres">Voir les offres</Link>
      </Button>
    </Page>
  )
}

function PaymentStatus({ sessionId }: { sessionId: string }) {
  const { shown, retry } = usePaymentStatus(sessionId)
  const heading = useRef<HTMLHeadingElement>(null)
  const isCredited = typeof shown === 'object'
  // The button that was pressed goes away: the focus goes back to the heading.
  const checkAgain = () => {
    retry()
    heading.current?.focus()
  }

  // A screen reader starts again from the heading when it changes.
  useEffect(() => {
    heading.current?.focus()
  }, [isCredited])

  if (isCredited) {
    return (
      <Page title={CONFIRMED} headingRef={heading}>
        <p role="status" className="mb-6 text-muted-foreground">
          {shown.credited} packs ajoutés à votre solde.
        </p>
        <Button asChild size="card" glow>
          <Link to="/vehicules/nouveau?etape=details">Reprendre mon véhicule</Link>
        </Button>
      </Page>
    )
  }

  return (
    <Page title={PENDING} headingRef={heading}>
      {shown === 'error' ? (
        <div className="space-y-3 pt-2">
          <p role="alert">Impossible de vérifier le paiement.</p>
          <Button type="button" variant="secondary" size="card" onClick={checkAgain}>
            Réessayer
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p role="status" className="text-muted-foreground">
            Vos packs seront ajoutés dès la confirmation du paiement.
          </p>
          {shown === 'slow' && (
            <>
              <p role="status">La confirmation prend plus de temps que prévu.</p>
              <Button type="button" variant="secondary" size="card" onClick={checkAgain}>
                Vérifier à nouveau
              </Button>
            </>
          )}
        </div>
      )}
    </Page>
  )
}
