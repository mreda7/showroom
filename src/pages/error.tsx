import { Page } from '@/components/page'
import { Button } from '@/components/ui/button'

/** Replaces a page that failed. It never shows the error: the report holds the detail. */
export function ErrorPage() {
  return (
    <div role="alert">
      <Page title="Une erreur est survenue.">
        <Button
          className="mt-6"
          onClick={() => {
            window.location.reload()
          }}
        >
          Recharger
        </Button>
      </Page>
    </div>
  )
}
