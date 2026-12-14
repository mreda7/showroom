import { useLayoutEffect, type ReactNode, type Ref } from 'react'
import { cn } from 'cn'

interface PageProps {
  title: string
  children: ReactNode
  /** Shown above the title. */
  header?: ReactNode
  /** Replaces the title on screen, with the same words. */
  heading?: ReactNode
  /** Lets the caller move the focus to the title. */
  headingRef?: Ref<HTMLHeadingElement>
  className?: string
}

/** Column of a page, with its title on screen and in the browser tab. */
export function Page({
  title,
  children,
  header,
  heading = title,
  headingRef,
  className,
}: PageProps) {
  useLayoutEffect(() => {
    document.title = `${title} · ShowroomFlash`
  }, [title])

  return (
    <main
      className={cn(
        'column flex-1 space-y-2 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] pb-8',
        className,
      )}
    >
      {header}
      <h1
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-3xl tracking-tight outline-none"
      >
        {heading}
      </h1>
      {children}
    </main>
  )
}
