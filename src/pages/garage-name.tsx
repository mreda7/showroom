import { useState, type SyntheticEvent } from 'react'

import { Field } from '@/components/field'
import { LogoutButton } from '@/components/logout-button'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { checkGarageName } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { saveGarageName } from '@/lib/garage'
import { useMarkNamed, useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

interface Errors {
  garageName?: string
  /** Not about the field. */
  form?: string
}

/** Asked once, after a first sign-in with Google. `SessionGate` opens the application afterwards. */
export function GarageNamePage() {
  const markNamed = useMarkNamed()
  const userId = useUserId() ?? ''
  const [errors, setErrors] = useState<Errors>({})
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const name = String(new FormData(event.currentTarget).get('garageName') ?? '').trim()
    const invalid = checkGarageName(name)
    setErrors({ garageName: invalid })
    if (invalid) return

    setPending(true)
    const answer = await saveGarageName(supabase, name, userId)
    setPending(false)
    if (answer.result === 'accepted') markNamed(userId)
    else setErrors({ form: explain(answer) })
  }

  return (
    <PublicPage title="Nom de votre garage">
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
        {errors.form && (
          <p role="alert" className="text-destructive">
            {errors.form}
          </p>
        )}
        <RequestButton pending={pending} pendingText="Enregistrement en cours…">
          Continuer
        </RequestButton>
        <LogoutButton disabled={pending} />
      </form>
    </PublicPage>
  )
}
