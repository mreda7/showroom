import { Link } from 'react-router'

import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { Button } from '@/components/ui/button'

interface EmailLinkPageProps {
  title: string
  text: string
  label: string
  pending: boolean
  error?: string
  onOpen: () => void
}

/** Asks for a tap before the link is used: some mail scanners open every link. */
export function EmailLinkPage({ title, text, label, pending, error, onOpen }: EmailLinkPageProps) {
  return (
    <PublicPage title={title}>
      <p className="mt-4 mb-8 text-muted-foreground">{text}</p>
      {error && (
        <p role="alert" className="mb-5 text-destructive">
          {error}
        </p>
      )}
      <RequestButton pending={pending} pendingText="Vérification en cours…" onClick={onOpen}>
        {error ? 'Réessayer' : label}
      </RequestButton>
    </PublicPage>
  )
}

interface InvalidLinkPageProps {
  text: string
  /** Where to ask for another link. */
  to: string
  label: string
}

export function InvalidLinkPage({ text, to, label }: InvalidLinkPageProps) {
  return (
    <PublicPage title="Ce lien n’est plus valable">
      <p className="mt-4 mb-8 text-muted-foreground">{text}</p>
      <Button asChild>
        <Link to={to}>{label}</Link>
      </Button>
      <TextLink to="/connexion">Se connecter</TextLink>
    </PublicPage>
  )
}
