import type { ReactNode } from 'react'

import { PublicPage } from '@/components/public-page'
import { TextLink } from '@/components/text-link'
import { LEGAL_NOTICE_DATE, LegalNotice } from '@/legal/legal-notice'
import { Privacy, PRIVACY_DATE } from '@/legal/privacy'
import { PUBLISHER, type Publisher } from '@/legal/publisher'
import { Terms, TERMS_DATE } from '@/legal/terms'

interface LegalPageProps {
  title: string
  date: string
  text: (props: { publisher: Publisher }) => ReactNode
}

function LegalPage({ title, date, text: Text }: LegalPageProps) {
  return (
    <PublicPage title={title} className="justify-start">
      {PUBLISHER ? (
        <div className="break-words">
          <p className="mt-4 text-sm text-muted-foreground">Version du {date}</p>
          <Text publisher={PUBLISHER} />
        </div>
      ) : (
        <p className="mt-4">Ce document n’est pas encore publié.</p>
      )}
      <TextLink to="/" className="mt-8">
        Retour à l’accueil
      </TextLink>
    </PublicPage>
  )
}

export const TermsPage = () => (
  <LegalPage title="Conditions d’utilisation" date={TERMS_DATE} text={Terms} />
)

export const PrivacyPage = () => (
  <LegalPage title="Politique de confidentialité" date={PRIVACY_DATE} text={Privacy} />
)

export const LegalNoticePage = () => (
  <LegalPage title="Mentions légales" date={LEGAL_NOTICE_DATE} text={LegalNotice} />
)
