import { Link } from 'react-router'

import { Page } from '@/components/page'
import { Button } from '@/components/ui/button'

export function NotFoundPage() {
  return (
    <Page title="Page introuvable">
      <p className="mb-6 text-muted-foreground">Cette adresse ne correspond à aucune page.</p>
      <Button asChild>
        <Link to="/">Retour à l’accueil</Link>
      </Button>
    </Page>
  )
}
