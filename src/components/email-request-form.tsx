import { useState, type SyntheticEvent } from 'react'

import { EmailField } from '@/components/field'
import { RequestButton } from '@/components/request-button'
import type { Answer } from '@/lib/account'
import { checkEmail } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import { useInvalidFocus } from '@/lib/use-invalid-focus'
import { useSecondsLeft } from '@/lib/use-seconds-left'

/** Seconds before another email: the server refuses one that comes too early. */
const DELAY = 60

interface Notice {
  sent?: boolean
  emailError?: string
  error?: string
}

interface EmailRequestFormProps {
  label: string
  /** The same for every address. */
  sentText: string
  /** Missing: the form asks for it. */
  address?: string
  /** When the last request ended, in milliseconds. */
  requestedAt?: number
  send: (email: string) => Promise<Answer>
  onRequested: (requestedAt: number) => void
}

/** Asks for an email with a link, at most once a minute. */
export function EmailRequestForm({
  label,
  sentText,
  address,
  requestedAt,
  send,
  onRequested,
}: EmailRequestFormProps) {
  const [notice, setNotice] = useState<Notice>({})
  const form = useInvalidFocus(notice)
  const [pending, setPending] = useState(false)
  const secondsLeft = useSecondsLeft(requestedAt, DELAY)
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
    const answer = await send(email)
    setPending(false)
    // Whatever the answer: the delay says nothing about the account.
    onRequested(Date.now())
    if (answer.result === 'accepted') setNotice({ sent: true })
    else if (answer.result === 'invalid_email' && !address) {
      setNotice({ emailError: explain(answer) })
    } else setNotice({ error: explain(answer) })
  }

  return (
    <form
      ref={form}
      noValidate
      className="mt-8 space-y-5"
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      {!address && <EmailField error={notice.emailError} />}
      <div role="status">{notice.sent && <p>{sentText}</p>}</div>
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
        {label}
        {isWaiting && ` (${secondsLeft} s)`}
      </RequestButton>
    </form>
  )
}
