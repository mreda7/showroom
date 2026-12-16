import { ExternalLink } from 'lucide-react'

import { TextLink } from '@/components/text-link'
import { PUBLISHER } from '@/legal/publisher'

const DOCUMENTS = [
  ['/conditions', 'Conditions d’utilisation'],
  ['/confidentialite', 'Politique de confidentialité'],
  ['/mentions-legales', 'Mentions légales'],
  ['/conditions-de-vente', 'Conditions de vente'],
] as const

/**
 * Under a form that creates an account: a new tab keeps the content of the form. `reason` says why a
 * page that is not the sign-up shows it. Nobody accepts terms that are not published.
 */
export function LegalInvitation({ reason }: { reason?: string }) {
  return (
    <div className="mt-6 text-center text-sm text-muted-foreground">
      {reason && <p className="mb-2">{reason}</p>}
      {PUBLISHER && (
        <p className="mb-2">En créant un compte, vous acceptez les conditions d’utilisation.</p>
      )}
      <p>Consultez nos documents avant de créer votre compte :</p>
      <ul className="mt-1">
        {DOCUMENTS.map(([address, title]) => (
          <li key={address}>
            <TextLink to={address} target="_blank" className="mt-0">
              {title}
              <ExternalLink aria-hidden className="ml-1 inline size-4" />{' '}
              <span className="sr-only">(nouvel onglet)</span>
            </TextLink>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Every document, except the one at `current`. */
export function LegalLinks({ current }: { current?: string }) {
  return (
    <ul className="mt-6 flex flex-wrap justify-center gap-x-2">
      {DOCUMENTS.filter(([address]) => address !== current).map(([address, title]) => (
        <li key={address}>
          <TextLink to={address} className="mt-0">
            {title}
          </TextLink>
        </li>
      ))}
    </ul>
  )
}
