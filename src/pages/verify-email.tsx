import { useState, type SyntheticEvent } from 'react'
import { Link } from 'react-router'

import { EmailField } from '@/components/field'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { resendConfirmation } from '@/lib/account'
import { checkEmail } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { usePendingEmail } from '@/lib/pending-email'
import { supabase } from '@/lib/supabase'
import { useInvalidFocus } from '@/lib/use-invalid-focus'
import { useSecondsLeft } from '@/lib/use-seconds-left'

const RESEND_DELAY = 60

interface Notice {
  sent?: boolean
  emailError?: string
  error?: string
}

export function VerifyEmailPage() {
  const { pendingEmail, setPendingEmail } = usePendingEmail()
  const { address, requestedAt } = pendingEmail
  const [notice, setNotice] = useState<Notice>({})
  const form = useInvalidFocus(notice)
  const [pending, setPending] = useState(false)
  const secondsLeft = useSecondsLeft(requestedAt, RESEND_DELAY)
  const isWaiting = secondsLeft > 0

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || isWaiting) return
    const typed = new FormData(event.currentTarget).get('email')
    const email = address ?? String(typed ?? '').trim()
    const emailError = checkEmail(email)
    setNotice({ emailError })
    if (emailError) return

    setPending(true)
    const answer = await resendConfirmation(supabase, email, window.location.origin)
    setPending(false)
    // Whatever the answer: the delay says nothing about the account.
    setPendingEmail({ address, requestedAt: Date.now() })
    if (answer.result === 'accepted') setNotice({ sent: true })
    else if (answer.result === 'invalid_email' && !address) {
      setNotice({ emailError: explain(answer) })
    } else setNotice({ error: explain(answer) })
  }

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
      <form
        ref={form}
        noValidate
        className="mt-8 space-y-5"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        {!address && <EmailField error={notice.emailError} />}
        <div role="status">
          {notice.sent && (
            <p>Si un compte attend une confirmation, un nouvel email vient d’être envoyé.</p>
          )}
        </div>
        {notice.error && (
          <p role="alert" className="text-destructive">
            {notice.error}
          </p>
        )}
        <RequestButton
          variant={address || isWaiting ? 'outline' : 'default'}
          // The time left must stay readable.
          className="disabled:text-muted-foreground disabled:opacity-100"
          pending={pending}
          pendingText="Envoi en cours…"
          disabled={isWaiting}
        >
          Renvoyer l’email{isWaiting && ` (${secondsLeft} s)`}
        </RequestButton>
      </form>
      {address && <TextLink to="/inscription">Utiliser une autre adresse</TextLink>}
    </PublicPage>
  )
}
