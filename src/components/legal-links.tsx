import { ExternalLink } from 'lucide-react'

import { TextLink } from '@/components/text-link'

const DOCUMENTS = [
  ['/conditions', 'Conditions d’utilisation'],
  ['/confidentialite', 'Politique de confidentialité'],
  ['/mentions-legales', 'Mentions légales'],
] as const

/** Under a form that creates an account: a new tab keeps the content of the form. */
export function LegalInvitation() {
  return (
    <div className="mt-6 text-center text-sm text-muted-foreground">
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

export function LegalLinks() {
  return (
    <ul className="mt-6 flex flex-wrap justify-center gap-x-2">
      {DOCUMENTS.map(([address, title]) => (
        <li key={address}>
          <TextLink to={address} className="mt-0">
            {title}
          </TextLink>
        </li>
      ))}
    </ul>
  )
}
