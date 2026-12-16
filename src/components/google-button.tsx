import { useEffect } from 'react'
import { useLocation } from 'react-router'

import { RequestButton } from '@/components/request-button'
import { GOOGLE_FAILED, leaveForGoogle } from '@/lib/google'
import { usePublicContext } from '@/lib/public-context'
import { supabase } from '@/lib/supabase'

interface GoogleButtonProps {
  /** The page that shows the button, and where Google sends the user back. */
  page: '/connexion' | '/inscription'
  leaving: boolean
  onLeaving: (leaving: boolean) => void
  /** Without a message, the previous one goes away. */
  onError: (message?: string) => void
  disabled: boolean
}

/** Shows nothing while the Google provider of the project is off. */
export function GoogleButton({ page, leaving, onLeaving, onError, disabled }: GoogleButtonProps) {
  const { isGoogleOffered } = usePublicContext()
  const { search } = useLocation()

  useEffect(() => {
    // The browser may show again the page that it left, as it was.
    const comeBack = ({ persisted }: PageTransitionEvent) => {
      if (persisted) onLeaving(false)
    }
    window.addEventListener('pageshow', comeBack)
    return () => {
      window.removeEventListener('pageshow', comeBack)
    }
  }, [onLeaving])

  async function leave() {
    onError()
    onLeaving(true)
    if (await leaveForGoogle(supabase, page, search)) return
    onLeaving(false)
    onError(GOOGLE_FAILED)
  }

  if (!isGoogleOffered) return null
  return (
    <div className="mt-5 space-y-5">
      <p className="flex items-center gap-3 text-sm text-muted-foreground before:flex-1 before:border-t after:flex-1 after:border-t">
        ou
      </p>
      <RequestButton
        type="button"
        variant="outline"
        pending={leaving}
        pendingText="Ouverture de Google…"
        disabled={disabled}
        onClick={() => {
          void leave()
        }}
      >
        <img src="/google.svg" alt="" className="size-5" />
        Continuer avec Google
      </RequestButton>
    </div>
  )
}
