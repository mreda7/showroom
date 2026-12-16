import { Copy } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { listingText } from '@/lib/listing-text'
import type { AdCopy } from '@/lib/vehicle-pack'

const COPIED = 'Annonce copiée'
const BY_HAND = 'Sélectionnez le texte puis copiez-le.'

/**
 * Copies the whole listing as plain text. When the browser refuses, the text is shown, selected, to
 * copy by hand. The listing never goes to monitoring.
 */
export function CopyListing({ adCopy }: { adCopy: AdCopy }) {
  const [state, setState] = useState<'idle' | 'copied' | 'refused'>('idle')
  const box = useRef<HTMLTextAreaElement>(null)
  const hintId = useId()
  const text = listingText(adCopy)

  useEffect(() => {
    if (state !== 'refused') return
    box.current?.focus()
    box.current?.select()
  }, [state])

  const copy = async () => {
    try {
      // Missing without HTTPS and in some web views.
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('No clipboard')
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      setState('refused')
    }
  }

  return (
    <div className="space-y-3">
      <Button variant="outline" onClick={() => void copy()}>
        <Copy aria-hidden />
        Copier l&apos;annonce
      </Button>
      <p role="status" className="text-sm">
        {state === 'copied' ? COPIED : ''}
      </p>
      {state === 'refused' && (
        <div className="space-y-2">
          <label htmlFor={`${hintId}-text`} className="text-sm text-muted-foreground">
            Texte de l&apos;annonce
          </label>
          <Textarea
            ref={box}
            id={`${hintId}-text`}
            readOnly
            value={text}
            aria-describedby={hintId}
            className="min-h-40"
          />
          <p id={hintId} className="text-sm">
            {BY_HAND}
          </p>
        </div>
      )}
    </div>
  )
}
