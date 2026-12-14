import { Link } from 'react-router'

import { EmailRequestForm } from '@/components/email-request-form'
import { PublicPage } from '@/components/public-page'
import { TextLink } from '@/components/text-link'
import { resendConfirmation } from '@/lib/account'
import { usePublicContext } from '@/lib/public-context'
import { supabase } from '@/lib/supabase'

export function VerifyEmailPage() {
  const { pendingEmail, setPendingEmail } = usePublicContext()
  const { address, requestedAt } = pendingEmail

  return (
    <PublicPage title="Vérifiez vos emails">
      <div className="mt-4 space-y-4 text-muted-foreground">
        {address ? (
          <p>
            Si cette adresse peut être utilisée, un email vient d’être envoyé à{' '}
            <strong className="wrap-anywhere text-foreground">{address}</strong>. Ouvrez le lien
            qu’il contient pour activer votre compte.
          </p>
        ) : (
          <p>Indiquez votre adresse pour recevoir un nouveau lien de confirmation.</p>
        )}
        <p>
          Rien reçu ? Regardez dans vos spams. Si vous avez déjà un compte,{' '}
          <Link
            to="/connexion"
            className="rounded-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            connectez-vous
          </Link>
          .
        </p>
      </div>
      <EmailRequestForm
        label="Renvoyer l’email"
        sentText="Si un compte attend une confirmation, un nouvel email vient d’être envoyé."
        address={address}
        requestedAt={requestedAt}
        send={async (email) => {
          const answer = await resendConfirmation(supabase, email, window.location.origin)
          // Whatever the answer: the delay says nothing about the account.
          setPendingEmail({ address, requestedAt: Date.now() })
          return answer
        }}
      />
      {address && <TextLink to="/inscription">Utiliser une autre adresse</TextLink>}
    </PublicPage>
  )
}
