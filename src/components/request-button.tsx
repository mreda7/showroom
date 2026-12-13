import type { ComponentProps } from 'react'

import { Button } from '@/components/ui/button'

interface RequestButtonProps extends ComponentProps<typeof Button> {
  pending: boolean
  /** Shown and announced while the request runs. */
  pendingText: string
}

/** Button that sends a request: one at a time. */
export function RequestButton({
  pending,
  pendingText,
  disabled,
  children,
  ...props
}: RequestButtonProps) {
  return (
    <>
      <Button disabled={pending || disabled} {...props}>
        {pending ? pendingText : children}
      </Button>
      {/* Always there: a screen reader only announces a change. */}
      <span role="status" className="sr-only">
        {pending && pendingText}
      </span>
    </>
  )
}
