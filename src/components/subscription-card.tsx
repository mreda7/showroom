import { useEffect, useId, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/monitoring'
import { useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { openBillingPortal, type Subscription } from '@/lib/subscription'
import type { SubscriptionRead } from '@/lib/use-subscription'
import { formatDay } from '@/lib/vehicle-pack'

const PLANS: Record<Subscription['plan'], string> = { starter: 'Starter', pro: 'Pro' }
const PORTAL_ERROR = 'Le portail de paiement est indisponible. Réessayez plus tard.'

/** What the card says of a subscription that is not ended. */
function Details({ subscription }: { subscription: Subscription }) {
  const { status, current_period_end: end } = subscription
  if (status === 'incomplete') return <p>Paiement en cours de validation.</p>
  if (status === 'past_due' || status === 'unpaid' || status === 'paused') {
    return (
      <>
        <p role="alert" className="font-bold text-destructive">
          Paiement échoué
        </p>
        <p className="text-sm text-muted-foreground">Mettez à jour votre carte dans le portail.</p>
      </>
    )
  }
  if (subscription.cancel_at_period_end) {
    return (
      <>
        <p>Résiliation le {formatDay(end)}</p>
        <p className="text-sm text-muted-foreground">
          Votre formule reste active jusqu’à cette date.
        </p>
      </>
    )
  }
  return <p className="text-muted-foreground">Renouvellement le {formatDay(end)}</p>
}

interface SubscriptionCardProps {
  subscription: SubscriptionRead
  reload: () => void
}

/** The plan of the garage. Card, invoices and cancellation are in the Stripe customer portal. */
export function SubscriptionCard({ subscription, reload }: SubscriptionCardProps) {
  const headingId = useId()
  const userId = useUserId() ?? ''
  const navigate = useNavigate()
  const [isOpening, setIsOpening] = useState(false)
  const [portalError, setPortalError] = useState(false)

  // Back from the portal through the history, the page is shown as it was left.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setIsOpening(false)
    }
    window.addEventListener('pageshow', restored)
    return () => {
      window.removeEventListener('pageshow', restored)
    }
  }, [])

  const manage = () => {
    if (isOpening) return
    setIsOpening(true)
    setPortalError(false)
    void openBillingPortal(supabase, userId, window.location.origin).then((answer) => {
      if (answer.result === 'accepted') {
        const url = new URL(answer.url)
        if (url.origin !== window.location.origin) {
          // A top-level navigation: the page stays busy until it leaves.
          window.location.assign(answer.url)
          return
        }
        // The simulated portal is a page of the app: it opens in the app, and comes back at once.
        setIsOpening(false)
        void navigate(`${url.pathname}${url.search}${url.hash}`)
        reload()
        return
      }
      // The status and the code only: never the URL, the plan or the date.
      if (answer.result === 'unexpected') {
        reportError(new Error(`Unexpected answer: ${answer.detail}`))
      }
      setIsOpening(false)
      setPortalError(true)
    })
  }

  return (
    <section aria-labelledby={headingId} className="space-y-3 pt-6">
      <h2 id={headingId} className="text-xl">
        Abonnement
      </h2>
      <div className="space-y-3 rounded-xl border bg-card p-5">
        {subscription === undefined && (
          <>
            <p aria-hidden="true" className="text-muted-foreground">
              —
            </p>
            <p role="status" className="sr-only">
              Chargement…
            </p>
          </>
        )}
        {subscription === 'unreadable' && (
          <>
            <p role="alert">Abonnement indisponible.</p>
            <Button type="button" variant="secondary" size="card" onClick={reload}>
              Réessayer
            </Button>
          </>
        )}
        {subscription === null && (
          <>
            <p className="text-muted-foreground">Aucun abonnement.</p>
            <Button asChild variant="secondary" size="card">
              <Link to="/offres">Voir les offres</Link>
            </Button>
          </>
        )}
        {typeof subscription === 'object' && subscription !== null && (
          <>
            <p className="text-lg font-bold">Formule {PLANS[subscription.plan]}</p>
            <Details subscription={subscription} />
            <Button
              type="button"
              variant="secondary"
              size="card"
              disabled={isOpening}
              aria-busy={isOpening}
              onClick={manage}
            >
              Gérer mon abonnement
            </Button>
            {portalError && (
              <p role="alert" className="text-destructive">
                {PORTAL_ERROR}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
