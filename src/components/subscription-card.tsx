import { useId } from 'react'

/** The offers of the garage. Paid offers come later. */
export function SubscriptionCard() {
  const headingId = useId()

  return (
    <section aria-labelledby={headingId} className="space-y-3 pt-6">
      <h2 id={headingId} className="text-xl">
        Abonnement
      </h2>
      <div className="rounded-xl border bg-card p-5">
        <p className="text-muted-foreground">Les formules payantes arrivent bientôt.</p>
      </div>
    </section>
  )
}
