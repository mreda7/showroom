import { useNavigate } from 'react-router'

import { EmailLinkPage, InvalidLinkPage } from '@/components/email-link-page'
import { confirmEmail } from '@/lib/account'
import { confirmationClient } from '@/lib/supabase'
import { useEmailLink } from '@/lib/use-email-link'

export function ConfirmationPage() {
  const navigate = useNavigate()
  const { status, error, open } = useEmailLink('email', (token) =>
    confirmEmail(confirmationClient, token),
  )

  async function confirm() {
    if (await open()) await navigate('/connexion', { state: { confirmed: true } })
  }

  if (status === 'refused') {
    return (
      <InvalidLinkPage
        text="Demandez-en un nouveau. S’il a déjà servi, connectez-vous."
        to="/verifier-email"
        label="Recevoir un nouveau lien"
      />
    )
  }

  return (
    <EmailLinkPage
      title="Confirmez votre adresse"
      text="Dernière étape : confirmez que cette adresse email est la vôtre."
      label="Confirmer mon adresse"
      pending={status === 'pending'}
      error={error}
      onOpen={() => {
        void confirm()
      }}
    />
  )
}
