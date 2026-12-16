import { useEffect, useId, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { Page } from '@/components/page'
import { TextLink } from '@/components/text-link'
import { Button } from '@/components/ui/button'
import { explainCheckout, rememberOffer, startCheckout } from '@/lib/checkout'
import { reportError } from '@/lib/monitoring'
import { readOffers, type Offer } from '@/lib/offers'
import { useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { useSubscription } from '@/lib/use-subscription'

const NAMES: Record<Offer['id'], string> = {
  discovery: 'Pack Découverte',
  starter: 'Starter',
  pro: 'Pro',
}
const PERIODS: Record<NonNullable<Offer['interval']>, string> = { month: 'mois', year: 'an' }
const SOON = 'Cette formule ne peut pas encore être choisie.'
const SUBSCRIBED = 'Abonnement en cours'
const SUBSCRIBED_REASON = 'Gérez votre abonnement depuis la page Mes véhicules.'

const EUROS = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })

/** An amount of the server, in cents: `12,34 €`. */
const formatAmount = (cents: number) => EUROS.format(cents / 100)

interface OfferCardProps {
  offer: Offer
  isOpening: boolean
  /** A non-ended subscription exists: no plan can be chosen. */
  isSubscribed: boolean
  onChoose: () => void
}

function OfferCard({ offer, isOpening, isSubscribed, onChoose }: OfferCardProps) {
  const headingId = useId()
  const reasonId = useId()
  const name = NAMES[offer.id]
  const period = offer.interval && ` / ${PERIODS[offer.interval]}`
  const isPack = offer.kind === 'pack'

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id={headingId} className="text-xl">
          {name}
        </h2>
        {offer.credits !== null && <p className="text-sm font-bold">{offer.credits} packs</p>}
      </div>
      {offer.amountExclVat !== null && offer.amountInclVat !== null && (
        <div>
          <p className="text-2xl font-bold">
            {formatAmount(offer.amountExclVat)} HT{period}
          </p>
          <p className="text-sm text-muted-foreground">
            {formatAmount(offer.amountInclVat)} TTC{period}
          </p>
        </div>
      )}
      {isPack && (
        <p className="text-sm text-muted-foreground">Sans expiration · 6 photos par pack</p>
      )}
      {isPack || (offer.available && !isSubscribed) ? (
        <Button
          type="button"
          size="card"
          glow
          disabled={isOpening}
          aria-busy={isOpening}
          onClick={onChoose}
        >
          {isPack ? `Choisir le ${name}` : `Choisir ${name}`}
        </Button>
      ) : (
        <>
          <Button
            type="button"
            size="card"
            variant="secondary"
            disabled
            aria-describedby={reasonId}
          >
            {isSubscribed ? SUBSCRIBED : 'Bientôt disponible'}
          </Button>
          <p id={reasonId} className="text-sm text-muted-foreground">
            {isSubscribed ? SUBSCRIBED_REASON : SOON}
          </p>
        </>
      )}
    </section>
  )
}

/** The offers of the garage: the Discovery Pack opens Stripe Checkout. Credits come only from the webhook. */
export function OffersPage() {
  const heading = useRef<HTMLHeadingElement>(null)
  const userId = useUserId() ?? ''
  const [searchParams] = useSearchParams()
  const isCancelled = searchParams.get('paiement') === 'annule'
  const [offers, setOffers] = useState<Offer[] | 'unreadable'>()
  const [attempt, setAttempt] = useState(0)
  const [isOpening, setIsOpening] = useState(false)
  const [checkoutError, setCheckoutError] = useState<string>()
  const { subscription, refresh: readSubscriptionAgain } = useSubscription()
  // Unreadable: the plans stay open, and `checkout` refuses a second subscription.
  const isSubscribed = typeof subscription === 'object' && subscription !== null

  useEffect(() => {
    heading.current?.focus()
  }, [])

  useEffect(() => {
    let isCurrent = true
    void readOffers(supabase, (detail) => {
      reportError(new Error(`Unreadable offers: ${detail}`))
    })
      .catch(() => 'unreadable' as const)
      .then((read) => {
        if (isCurrent) setOffers(read)
      })
    return () => {
      isCurrent = false
    }
  }, [attempt])

  const choose = (offer: Offer) => {
    if (isOpening) return
    setIsOpening(true)
    setCheckoutError(undefined)
    void startCheckout(supabase, offer.id, userId, window.location.origin).then((answer) => {
      if (answer.result === 'accepted') {
        // A top-level navigation: the page stays busy until it leaves.
        rememberOffer(offer.id)
        window.location.assign(answer.url)
        return
      }
      setIsOpening(false)
      setCheckoutError(explainCheckout(answer))
      if (answer.result === 'already_bought') setAttempt((count) => count + 1)
      if (answer.result === 'already_subscribed') readSubscriptionAgain()
    })
  }

  // The plans show once the subscription is read: never enabled, then disabled.
  const isLoading = offers === undefined || (Array.isArray(offers) && subscription === undefined)
  const shown =
    Array.isArray(offers) && !isLoading
      ? offers.filter((offer) => offer.kind !== 'pack' || offer.available)
      : []

  return (
    <Page title="Offres" headingRef={heading}>
      {isCancelled && (
        <div className="space-y-1 rounded-xl border p-4">
          <p role="status" className="text-sm">
            Paiement annulé. Aucun montant n’a été prélevé.
          </p>
          <TextLink to="/vehicules/nouveau?etape=details" className="mx-0 mt-0 px-0">
            Retour à mon véhicule
          </TextLink>
        </div>
      )}
      {isLoading && (
        <p role="status" className="py-4 text-muted-foreground">
          Chargement des offres…
        </p>
      )}
      {offers === 'unreadable' && (
        <div className="space-y-3 pt-4">
          <p role="alert">Les offres sont momentanément indisponibles.</p>
          <Button
            type="button"
            variant="secondary"
            size="card"
            onClick={() => {
              setOffers(undefined)
              setAttempt((count) => count + 1)
            }}
          >
            Réessayer
          </Button>
        </div>
      )}
      {Array.isArray(offers) && !isLoading && (
        <div className="space-y-4 pt-4">
          {shown.map((offer) => (
            <OfferCard
              key={offer.id}
              offer={offer}
              isOpening={isOpening}
              isSubscribed={isSubscribed}
              onChoose={() => {
                choose(offer)
              }}
            />
          ))}
          {checkoutError && (
            <p role="alert" className="text-center text-destructive">
              {checkoutError}
            </p>
          )}
          <p className="text-center text-sm text-muted-foreground">
            En choisissant une offre, vous acceptez les{' '}
            <Link
              to="/conditions-de-vente"
              className="inline-block min-h-6 rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              conditions de vente
            </Link>
            .
          </p>
        </div>
      )}
    </Page>
  )
}
