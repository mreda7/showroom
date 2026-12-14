import { useState, type SyntheticEvent } from 'react'
import { Navigate } from 'react-router'

import { EmailLinkPage, InvalidLinkPage } from '@/components/email-link-page'
import { Field } from '@/components/field'
import { Loading } from '@/components/loading'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { Button } from '@/components/ui/button'
import { changePassword, openRecovery } from '@/lib/account'
import { checkPassword, PASSWORD_HINT } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { useSession, useUserId } from '@/lib/session'
import { closeSession, readStoredUserId } from '@/lib/stored-session'
import { supabase } from '@/lib/supabase'
import { useEmailLink } from '@/lib/use-email-link'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

export function NewPasswordPage() {
  const session = useSession()
  const userId = useUserId() ?? ''
  const { status, error, open } = useEmailLink('recovery', (token) => openRecovery(supabase, token))
  const [wasRecovering, setWasRecovering] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  if (session === 'recovering' && !wasRecovering) setWasRecovering(true)

  if (status === 'ready' || status === 'pending') {
    return (
      <EmailLinkPage
        title="Choisissez un nouveau mot de passe"
        text="Touchez « Continuer » pour utiliser le lien reçu par email. Il ne sert qu’une fois."
        label="Continuer"
        pending={status === 'pending'}
        error={error}
        onOpen={() => {
          void open()
        }}
      />
    )
  }
  if (session === 'recovering') {
    return (
      <NewPasswordForm
        key={userId}
        userId={userId}
        onCancel={() => {
          setCancelled(true)
          void closeSession()
        }}
      />
    )
  }
  if (session === 'loading') return <Loading />
  // The password is changed, here or in another tab.
  if (wasRecovering && session === 'signed in') return <Navigate to="/vehicules/nouveau" replace />
  if (cancelled) return <Navigate to="/connexion" replace />
  return (
    <InvalidLinkPage
      text="Demandez-en un nouveau pour choisir votre mot de passe."
      to="/mot-de-passe-oublie"
      label="Demander un nouveau lien"
    />
  )
}

interface Errors {
  password?: string
  /** Not about the field. */
  form?: string
}

/** The page changes by itself once the recovery is over. */
function NewPasswordForm({ userId, onCancel }: { userId: string; onCancel: () => void }) {
  const [errors, setErrors] = useState<Errors>({})
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const password = String(new FormData(event.currentTarget).get('password') ?? '')
    const invalid = checkPassword(password)
    setErrors({ password: invalid })
    if (invalid) return

    setPending(true)
    const answer = await changePassword(supabase, password, userId)
    // The server does not accept this recovery any more: another link is needed.
    // Another account may have replaced it during the request: its session stays.
    const isReplaced = (readStoredUserId() ?? userId) !== userId
    if (answer.result === 'invalid_link' && !isReplaced) await closeSession()
    setPending(false)
    if (answer.result === 'same_password' || answer.result === 'weak_password') {
      setErrors({ password: explain(answer) })
    } else setErrors({ form: explain(answer) })
  }

  return (
    <PublicPage title="Nouveau mot de passe">
      <form
        ref={form}
        noValidate
        className="mt-8 space-y-5"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <Field
          label="Nouveau mot de passe"
          name="password"
          type="password"
          autoComplete="new-password"
          hint={PASSWORD_HINT}
          error={errors.password}
        />
        {errors.form && (
          <p role="alert" className="text-destructive">
            {errors.form}
          </p>
        )}
        <RequestButton pending={pending} pendingText="Enregistrement en cours…">
          Enregistrer
        </RequestButton>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Annuler
        </Button>
      </form>
    </PublicPage>
  )
}
