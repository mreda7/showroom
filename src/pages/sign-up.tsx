import { useState, type SyntheticEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { EmailField, Field } from '@/components/field'
import { GoogleButton } from '@/components/google-button'
import { LegalInvitation } from '@/components/legal-links'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { signUp, type Refusal } from '@/lib/account'
import { checkEmail, checkGarageName, checkPassword, PASSWORD_HINT } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { readCampaign, withCampaign } from '@/lib/campaign'
import { usePublicContext } from '@/lib/public-context'
import { supabase } from '@/lib/supabase'
import { useGoogleReturn } from '@/lib/use-google-return'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

interface Errors {
  garageName?: string
  email?: string
  password?: string
  /** Not about one field. */
  form?: string
}

const FIELD_OF: Partial<Record<Refusal, keyof Errors>> = {
  disposable_email: 'email',
  invalid_email: 'email',
  weak_password: 'password',
}

export function SignUpPage() {
  const navigate = useNavigate()
  const { search } = useLocation()
  const { setPendingEmail } = usePublicContext()
  const googleError = useGoogleReturn()
  const [errors, setErrors] = useState<Errors>({ form: googleError })
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)
  const [leaving, setLeaving] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || leaving) return
    const data = new FormData(event.currentTarget)
    const read = (name: string) => String(data.get(name) ?? '')
    const fields = {
      garageName: read('garageName').trim(),
      email: read('email').trim(),
      password: read('password'),
      campaign: readCampaign(search),
    }
    const invalid: Errors = {
      garageName: checkGarageName(fields.garageName),
      email: checkEmail(fields.email),
      password: checkPassword(fields.password),
    }
    setErrors(invalid)
    if (Object.values(invalid).some(Boolean)) return

    setPending(true)
    const answer = await signUp(supabase, fields, window.location.origin)
    setPending(false)
    if (answer.result === 'accepted') {
      setPendingEmail({ address: fields.email, requestedAt: Date.now() })
      await navigate('/verifier-email')
    } else {
      setErrors({ [FIELD_OF[answer.result] ?? 'form']: explain(answer) })
    }
  }

  return (
    <PublicPage title="Créer mon garage">
      <form
        ref={form}
        noValidate
        className="mt-8 space-y-5"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <Field
          label="Nom du garage"
          name="garageName"
          autoComplete="organization"
          error={errors.garageName}
        />
        <EmailField error={errors.email} />
        <Field
          label="Mot de passe"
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
        <RequestButton pending={pending} pendingText="Création du compte…" disabled={leaving}>
          Créer mon compte
        </RequestButton>
      </form>
      <GoogleButton
        page="/inscription"
        leaving={leaving}
        onLeaving={setLeaving}
        onError={(message) => {
          setErrors({ form: message })
        }}
        disabled={pending}
      />
      <TextLink to={withCampaign('/connexion', search)}>Déjà inscrit ? Se connecter</TextLink>
      <LegalInvitation />
    </PublicPage>
  )
}
