import { useLayoutEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { Button } from '@/components/ui/button'
import { confirmEmail } from '@/lib/account'
import { explain } from '@/lib/account-messages'
import { readConfirmationToken } from '@/lib/confirmation-link'
import { confirmationClient } from '@/lib/supabase'

export function ConfirmationPage() {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [link, setLink] = useState(hash)
  const [refusedLink, setRefusedLink] = useState<string>()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)

  // Another link, opened while this page is on screen.
  if (hash && hash !== link) {
    setLink(hash)
    setError(undefined)
  }

  // The token leaves the address, and so the history, before anything else.
  useLayoutEffect(() => {
    if (hash) void navigate({ hash: '' }, { replace: true })
  }, [hash, navigate])

  const token = readConfirmationToken(link)

  async function confirm(tokenHash: string) {
    if (pending) return
    setPending(true)
    setError(undefined)
    const answer = await confirmEmail(confirmationClient, tokenHash)
    setPending(false)
    if (answer.result === 'accepted') await navigate('/connexion', { state: { confirmed: true } })
    else if (answer.result === 'invalid_link') setRefusedLink(link)
    else setError(explain(answer))
  }

  if (!token || refusedLink === link) {
    return (
      <PublicPage title="Ce lien n’est plus valable">
        <p className="mt-4 mb-8 text-muted-foreground">
          Demandez-en un nouveau. S’il a déjà servi, connectez-vous.
        </p>
        <Button asChild>
          <Link to="/verifier-email">Recevoir un nouveau lien</Link>
        </Button>
        <TextLink to="/connexion">Se connecter</TextLink>
      </PublicPage>
    )
  }

  return (
    <PublicPage title="Confirmez votre adresse">
      <p className="mt-4 mb-8 text-muted-foreground">
        Dernière étape : confirmez que cette adresse email est la vôtre.
      </p>
      {error && (
        <p role="alert" className="mb-5 text-destructive">
          {error}
        </p>
      )}
      <RequestButton
        pending={pending}
        pendingText="Vérification en cours…"
        onClick={() => {
          void confirm(token)
        }}
      >
        {error ? 'Réessayer' : 'Confirmer mon adresse'}
      </RequestButton>
    </PublicPage>
  )
}
