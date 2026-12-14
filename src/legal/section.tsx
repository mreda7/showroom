import type { ReactNode } from 'react'

/** Part of a legal document. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8 space-y-3 [&_ul:not([aria-label])]:list-disc [&_ul:not([aria-label])]:space-y-1 [&_ul:not([aria-label])]:pl-5">
      <h2 className="text-xl">{title}</h2>
      {children}
    </section>
  )
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="rounded-sm break-words underline underline-offset-4 outline-none hover:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
    >
      {children}
    </a>
  )
}

export const EmailLink = ({ email }: { email: string }) => (
  <ExternalLink href={`mailto:${email}`}>{email}</ExternalLink>
)
