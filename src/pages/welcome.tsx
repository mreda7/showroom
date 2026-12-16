import { Camera, FileText, Sparkles, type LucideIcon } from 'lucide-react'
import { Link, useLocation } from 'react-router'

import { LegalLinks } from '@/components/legal-links'
import { PublicPage } from '@/components/public-page'
import { TextLink } from '@/components/text-link'
import { Button } from '@/components/ui/button'
import { withCampaign } from '@/lib/campaign'

const STEPS: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Camera, title: 'Photographiez', text: '1 à 6 photos, directement sur le parc.' },
  { icon: Sparkles, title: 'Décor showroom', text: 'Fond pro, plaque masquée avec votre logo.' },
  { icon: FileText, title: 'Annonce prête', text: 'Titre, présentation, points clés, contact.' },
]

/** `notice`: a message about what just happened, such as a deleted account. */
export function WelcomePage({ notice }: { notice?: string }) {
  const { search } = useLocation()
  return (
    <PublicPage
      title="Du parking au showroom en 2 minutes."
      heading={
        <span className="text-[1.75rem]">
          Du parking au <br />
          <span className="text-primary">showroom</span>{' '}
          <span className="whitespace-nowrap">en 2 minutes.</span>
        </span>
      }
      className="justify-start"
    >
      {notice && (
        <p role="status" className="mt-4 rounded-xl border p-4 text-sm">
          {notice}
        </p>
      )}
      <p className="mt-4 text-muted-foreground">
        Pour les garages et négociants indépendants&nbsp;: des photos qui vendent et une annonce
        rédigée, sans studio ni rédaction.
      </p>
      <ul className="my-8 space-y-3">
        {STEPS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex items-center gap-4 rounded-xl border bg-raised p-4">
            <Icon aria-hidden className="size-6 shrink-0 text-primary" />
            <div>
              <h2 className="font-sans text-base">{title}</h2>
              <p className="text-sm text-muted-foreground">{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-auto">
        <Button asChild glow>
          <Link to={withCampaign('/inscription', search)}>Commencer</Link>
        </Button>
        <Button asChild variant="outline" className="mt-3">
          <Link to={withCampaign('/essai', search)}>Essayer avec 1 photo</Link>
        </Button>
        <TextLink to={withCampaign('/connexion', search)}>Déjà inscrit ? Se connecter</TextLink>
        <LegalLinks />
      </div>
    </PublicPage>
  )
}
