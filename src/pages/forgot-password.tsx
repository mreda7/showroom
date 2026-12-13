import { useState } from 'react'

import { EmailRequestForm } from '@/components/email-request-form'
import { PublicPage } from '@/components/public-page'
import { TextLink } from '@/components/text-link'
import { askForRecovery } from '@/lib/account'
import { supabase } from '@/lib/supabase'

export function ForgotPasswordPage() {
  const [requestedAt, setRequestedAt] = useState<number>()

  return (
    <PublicPage title="Mot de passe oublié">
      <p className="mt-4 text-muted-foreground">
        Indiquez votre adresse pour recevoir un lien par email. Rien reçu ? Regardez dans vos spams.
      </p>
      <EmailRequestForm
        label="Recevoir un lien"
        sentText="Si un compte existe avec cette adresse, un email vient d’être envoyé. Ouvrez le lien qu’il contient pour choisir un nouveau mot de passe."
        requestedAt={requestedAt}
        send={async (email) => {
          const answer = await askForRecovery(supabase, email, window.location.origin)
          // The other answers do not depend on the account: the user can try again at once.
          if (answer.result === 'accepted') setRequestedAt(Date.now())
          return answer
        }}
      />
      <TextLink to="/connexion">Retour à la connexion</TextLink>
    </PublicPage>
  )
}
