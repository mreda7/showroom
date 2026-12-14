import { useLayoutEffect, useRef } from 'react'

/** Moves the focus to the first invalid field after each check, once its message is on screen. */
export function useInvalidFocus(check: object) {
  const form = useRef<HTMLFormElement>(null)

  useLayoutEffect(() => {
    form.current?.querySelector<HTMLInputElement>('[aria-invalid=true]')?.focus()
  }, [check])

  return form
}
