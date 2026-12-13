import { useEffect, type ReactNode } from 'react'

/** Column of a page, with its title on screen and in the browser tab. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · ShowroomFlash`
  }, [title])

  return (
    <main className="column flex-1 space-y-2 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] pb-8">
      <h1 className="text-3xl tracking-tight">{title}</h1>
      {children}
    </main>
  )
}
