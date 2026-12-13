import { useState, type SyntheticEvent } from 'react'
import { useNavigate } from 'react-router'

import { EmailField, Field } from '@/components/field'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { TextLink } from '@/components/text-link'
import { signUp, type Refusal } from '@/lib/account'
import { checkEmail, checkGarageName, checkPassword, PASSWORD_HINT } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { usePendingEmail } from '@/lib/pending-email'
import { supabase } from '@/lib/supabase'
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
  const { setPendingEmail } = usePendingEmail()
  const [errors, setErrors] = useState<Errors>({})
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const data = new FormData(event.currentTarget)
    const read = (name: string) => String(data.get(name) ?? '')
    const fields = {
      garageName: read('garageName').trim(),
      email: read('email').trim(),
      password: read('password'),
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
        <RequestButton pending={pending} pendingText="Création du compte…">
          Créer mon compte
        </RequestButton>
      </form>
      <TextLink to="/connexion">Déjà inscrit ? Se connecter</TextLink>
    </PublicPage>
  )
}
