import { useState, type SyntheticEvent } from 'react'
import { useLocation } from 'react-router'

import { EmailField, Field } from '@/components/field'
import { GoogleButton } from '@/components/google-button'
import { LegalInvitation } from '@/components/legal-links'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { logIn } from '@/lib/account'
import { checkEmail } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { withCampaign } from '@/lib/campaign'
import { usePublicContext } from '@/lib/public-context'
import { supabase } from '@/lib/supabase'
import { useGoogleReturn } from '@/lib/use-google-return'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

interface Errors {
  email?: string
  password?: string
  /** Not about one field. */
  form?: string
  /** The address may wait for its confirmation: the server does not say so. */
  refused?: boolean
}

/** `GuestOnly` opens the application once the session exists. */
export function LoginPage() {
  const location = useLocation()
  const state = location.state as { confirmed?: boolean } | null
  const { isGoogleOffered } = usePublicContext()
  const googleError = useGoogleReturn()
  const [errors, setErrors] = useState<Errors>({ form: googleError })
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)
  const [leaving, setLeaving] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || leaving) return
    const data = new FormData(event.currentTarget)
    const fields = {
      email: String(data.get('email') ?? '').trim(),
      password: String(data.get('password') ?? ''),
    }
    const invalid: Errors = {
      email: checkEmail(fields.email),
      // The rule of sign-up may change: it never applies to a password that exists.
      password: fields.password ? undefined : 'Saisissez votre mot de passe.',
    }
    setErrors(invalid)
    if (invalid.email || invalid.password) return

    setPending(true)
    const answer = await logIn(supabase, fields)
    setPending(false)
    if (answer.result === 'accepted') return
    const refused = answer.result === 'login_refused'
    setErrors({ form: explain(answer), refused })
    const password = form.current?.elements.namedItem('password')
    if (refused && password instanceof HTMLInputElement) {
      password.value = ''
      password.focus()
    }
  }

  return (
    <PublicPage title="Connexion">
      {state?.confirmed && !errors.form && (
        <p role="status" className="mt-4">
          Votre adresse est confirmée. Connectez-vous.
        </p>
      )}
      <form
        ref={form}
        noValidate
        className="mt-8 space-y-5"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <EmailField error={errors.email} />
        <Field
          label="Mot de passe"
          name="password"
          type="password"
          autoComplete="current-password"
          error={errors.password}
        />
        {errors.form && (
          <div>
            <p role="alert" className="text-destructive">
              {errors.form}
            </p>
            {errors.refused && (
              <TextLink to="/verifier-email" className="mx-0 mt-0 px-0">
                Renvoyer l’email de confirmation
              </TextLink>
            )}
          </div>
        )}
        <RequestButton pending={pending} pendingText="Connexion en cours…" disabled={leaving}>
          Se connecter
        </RequestButton>
      </form>
      <GoogleButton
        page="/connexion"
        leaving={leaving}
        onLeaving={setLeaving}
        onError={(message) => {
          setErrors({ form: message })
        }}
        disabled={pending}
      />
      <TextLink to="/mot-de-passe-oublie">Mot de passe oublié ?</TextLink>
      <TextLink to={withCampaign('/inscription', location.search)} className="mt-0">
        Pas encore de compte ? Créer mon garage
      </TextLink>
      {isGoogleOffered && (
        <LegalInvitation reason="Avec Google, la première connexion crée un compte." />
      )}
    </PublicPage>
  )
}
