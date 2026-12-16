import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from 'cn'
import { Zap } from 'lucide-react'
import { useLocation } from 'react-router'

import { Page } from '@/components/page'
import { FirstLocationContext } from '@/lib/session'

interface PublicPageProps {
  title: string
  heading?: ReactNode
  children: ReactNode
  className?: string
  /** A new value moves the focus to the title, as a new title does. By default, the title. */
  focusKey?: string
}

/** Page without tabs, with the logo. The focus goes to a new title, so that it is announced. */
export function PublicPage({ className, focusKey, ...page }: PublicPageProps) {
  const key = focusKey ?? page.title
  const heading = useRef<HTMLHeadingElement>(null)
  // The browser already announces the page that it loads.
  const isFirst = useLocation() === useContext(FirstLocationContext)
  const announced = useRef(isFirst ? key : undefined)

  useLayoutEffect(() => {
    if (announced.current === key) return
    announced.current = key
    heading.current?.focus()
  }, [key])

  return (
    <Page
      {...page}
      headingRef={heading}
      className={cn('flex flex-col justify-center space-y-0', className)}
      header={
        <p className="mb-9 flex items-center gap-2 font-heading text-lg font-bold">
          <span className="flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Zap aria-hidden className="size-5" />
          </span>
          ShowroomFlash
        </p>
      }
    />
  )
}
