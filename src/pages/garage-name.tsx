import { useContext, useEffect, useState, type SyntheticEvent } from 'react'
import type { Location } from 'react-router'

import { Field } from '@/components/field'
import { LogoutButton } from '@/components/logout-button'
import { PublicPage } from '@/components/public-page'
import { RequestButton } from '@/components/request-button'
import { sendCampaign } from '@/lib/account'
import { checkGarageName } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { readCampaign } from '@/lib/campaign'
import { saveGarageName } from '@/lib/garage'
import { FirstLocationContext, useMarkNamed, useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

interface Errors {
  garageName?: string
  /** Not about the field. */
  form?: string
}

/** The first addresses whose campaign was sent: once each, even if the page opens again. */
const sent = new WeakSet<Location>()

/**
 * The return from Google opened the application on the address that the user left, with its campaign:
 * the server stores it with the new account.
 */
function useSendCampaign() {
  const firstLocation = useContext(FirstLocationContext)

  useEffect(() => {
    if (!firstLocation || sent.has(firstLocation)) return
    sent.add(firstLocation)
    const campaign = readCampaign(firstLocation.search)
    if (campaign) void sendCampaign(supabase, campaign)
  }, [firstLocation])
}

/** Asked once, after a first sign-in with Google. `SessionGate` opens the application afterwards. */
export function GarageNamePage() {
  useSendCampaign()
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
