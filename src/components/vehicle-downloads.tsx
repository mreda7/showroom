import { Download } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { photoFileName, ZIP_NAME, zipPhotos } from '@/lib/photo-zip'
import { supabase } from '@/lib/supabase'

/** Signed on click: long enough to start the download, useless once copied. */
const SIGNED_URL_SECONDS = 60
/** Some browsers still read the object URL just after the click. */
const REVOKE_AFTER_MS = 500

const FAILED = 'Le téléchargement a échoué. Réessayez.'

/** Opens an address through a temporary link; `download` names a file of this origin. */
function openLink(href: string, download?: string) {
  const link = document.createElement('a')
  link.href = href
  if (download) link.download = download
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}

/** A signed address of a photo of `showroom-outputs`, or nothing. */
async function signPhoto(path: string, download?: string): Promise<string | undefined> {
  try {
    const { data } = await supabase.storage
      .from('showroom-outputs')
      .createSignedUrl(path, SIGNED_URL_SECONDS, download ? { download } : undefined)
    return data?.signedUrl ?? undefined
  } catch {
    return undefined
  }
}

/** The bytes of a photo of `showroom-outputs`. Throws when a step fails. */
async function fetchPhoto(path: string): Promise<Uint8Array> {
  const url = await signPhoto(path)
  if (!url) throw new Error('Unsigned photo')
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Photo ${String(response.status)}`)
  return new Uint8Array(await response.arrayBuffer())
}

/** Downloads the photos of a completed pack: each one, or all of them in a ZIP built here. */
export function VehicleDownloads({ paths }: { paths: string[] }) {
  const [isPreparing, setIsPreparing] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)

  const downloadOne = async (path: string, number: number) => {
    setHasFailed(false)
    // The name goes in the answer of Storage: `download` is ignored across origins.
    const url = await signPhoto(path, photoFileName(number))
    if (url) openLink(url)
    else setHasFailed(true)
  }

  const downloadAll = async () => {
    setHasFailed(false)
    setIsPreparing(true)
    try {
      const zip = await zipPhotos(await Promise.all(paths.map(fetchPhoto)))
      const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }))
      openLink(url, ZIP_NAME)
      setTimeout(() => {
        URL.revokeObjectURL(url)
      }, REVOKE_AFTER_MS)
    } catch {
      // Nothing is saved: a ZIP without one of the photos would look complete.
      setHasFailed(true)
    } finally {
      setIsPreparing(false)
    }
  }

  return (
    <div className="space-y-3">
      <Button glow disabled={isPreparing} onClick={() => void downloadAll()}>
        <Download aria-hidden />
        {isPreparing ? 'Préparation…' : 'Tout télécharger'}
      </Button>
      <ul className="grid grid-cols-2 gap-2">
        {paths.map((path, index) => {
          const number = index + 1
          return (
            <li key={path}>
              <Button
                variant="outline"
                size="card"
                aria-label={`Télécharger la photo ${String(number)}`}
                onClick={() => void downloadOne(path, number)}
              >
                <Download aria-hidden />
                {`Photo ${String(number)}`}
              </Button>
            </li>
          )
        })}
      </ul>
      {hasFailed && (
        <p role="alert" className="text-destructive">
          {FAILED}
        </p>
      )}
    </div>
  )
}
