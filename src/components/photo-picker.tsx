import { type ChangeEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/monitoring'
import { type PhotoFailure, processPhoto } from '@/lib/photos/process'
import { deleteRawPhoto, uploadRawPhoto } from '@/lib/raw-uploads'
import { supabase } from '@/lib/supabase'

export interface DraftPhoto {
  /** The photo ID: a UUID, the last part of the stored path. */
  id: string
  path?: string
  previewUrl?: string
  status: 'processing' | 'uploading' | 'uploaded' | 'failed'
}

interface PhotoPickerProps {
  photos: DraftPhoto[]
  limit: 4 | 6
  draftId: string
  userId: string
  onChange: (photos: DraftPhoto[]) => void
}

const FORMAT = 'Format non pris en charge. Choisissez une photo JPEG, PNG ou WebP.'
const QUOTA = 'Trop de photos envoyées aujourd’hui. Réessayez demain.'

/** The message of each photo that cannot be prepared. */
export const PHOTO_FAILURES: Record<PhotoFailure, string> = {
  unsupported: FORMAT,
  heic_undecodable:
    'Votre navigateur ne peut pas lire cette photo HEIC. Choisissez une photo JPEG, PNG ou WebP.',
  unreadable: 'Impossible de lire cette photo.',
  too_large: 'Cette photo est trop lourde. Choisissez une autre photo.',
}

/**
 * The photos of a vehicle draft: each chosen photo is prepared in the browser, then sent at once.
 * Controlled: the parent keeps the list, this component keeps the prepared files for a retry.
 */
export function PhotoPicker({ photos, limit, draftId, userId, onChange }: PhotoPickerProps) {
  // The list after the last change: uploads end after the parent has rendered other changes.
  const latest = useRef(photos)
  useLayoutEffect(() => {
    latest.current = photos
  })
  const files = useRef(new Map<string, Blob>())
  const previews = useRef(new Set<string>())
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const galleryButton = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** The position of the removed tile, until the focus moved. */
  const removedAt = useRef<number>(undefined)
  const [message, setMessage] = useState<string>()

  useEffect(() => {
    const created = previews.current
    return () => {
      for (const url of created) URL.revokeObjectURL(url)
      created.clear()
    }
  }, [])

  useEffect(() => {
    const index = removedAt.current
    if (index === undefined) return
    removedAt.current = undefined
    const next = list.current?.querySelectorAll<HTMLButtonElement>('[data-remove]')[index]
    ;(next ?? galleryButton.current)?.focus()
  }, [photos])

  function update(change: (current: DraftPhoto[]) => DraftPhoto[]) {
    latest.current = change(latest.current)
    onChange(latest.current)
  }

  const patch = (id: string, values: Partial<DraftPhoto>) => {
    update((current) => current.map((photo) => (photo.id === id ? { ...photo, ...values } : photo)))
  }

  const isKept = (id: string) => latest.current.some((photo) => photo.id === id)

  /** Removes a photo from the list and frees what this component created for it. */
  function discard(id: string) {
    const url = latest.current.find((photo) => photo.id === id)?.previewUrl
    if (url && previews.current.delete(url)) URL.revokeObjectURL(url)
    files.current.delete(id)
    update((current) => current.filter((photo) => photo.id !== id))
  }

  async function send(id: string) {
    const blob = files.current.get(id)
    if (!blob) return
    patch(id, { status: 'uploading' })
    const answer = await uploadRawPhoto(supabase, blob, { userId, draftId, photoId: id })
    if (!isKept(id)) {
      // Removed during the upload.
      if (answer.result === 'accepted') void deleteRawPhoto(supabase, answer.path)
      return
    }
    if (answer.result === 'accepted') {
      files.current.delete(id)
      patch(id, { status: 'uploaded', path: answer.path })
    } else if (answer.result === 'refused' || answer.result === 'quota') {
      discard(id)
      setMessage(answer.result === 'quota' ? QUOTA : FORMAT)
    } else {
      if (answer.result === 'unexpected') {
        reportError(new Error(`Unexpected answer: ${answer.detail}`))
      }
      patch(id, { status: 'failed' })
    }
  }

  async function add(chosen: File[]) {
    setMessage(undefined)
    const free = limit - latest.current.length
    if (chosen.length === 0 || free <= 0) return
    if (chosen.length > free) {
      setMessage(
        `Seules les ${free} premières photos ont été ajoutées : limite de ${limit} photos.`,
      )
    }
    const added = chosen.slice(0, free).map((file) => ({ file, id: crypto.randomUUID() }))
    update((current) => [
      ...current,
      ...added.map(({ id }): DraftPhoto => ({ id, status: 'processing' })),
    ])
    // One at a time: a phone has little memory for full-size photos.
    for (const { file, id } of added) {
      const result = await processPhoto(file)
      if (!isKept(id)) continue
      if (!result.ok) {
        discard(id)
        setMessage(PHOTO_FAILURES[result.reason])
        // A fixed text: never the name or a byte of the file.
        if (result.reason === 'unreadable') reportError(new Error('Unreadable photo'))
        continue
      }
      const previewUrl = URL.createObjectURL(result.blob)
      previews.current.add(previewUrl)
      files.current.set(id, result.blob)
      patch(id, { previewUrl })
      void send(id)
    }
  }

  function remove(index: number) {
    const photo = latest.current[index]
    if (!photo) return
    removedAt.current = index
    discard(photo.id)
    if (photo.path) void deleteRawPhoto(supabase, photo.path)
  }

  function chooseFrom(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.currentTarget.files ?? [])
    // The same file can then be chosen again.
    event.currentTarget.value = ''
    void add(chosen)
  }

  const isFull = photos.length >= limit

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Button
          type="button"
          variant="outline"
          size="card"
          disabled={isFull}
          onClick={() => camera.current?.click()}
        >
          Caméra
        </Button>
        <Button
          ref={galleryButton}
          type="button"
          variant="outline"
          size="card"
          disabled={isFull}
          onClick={() => gallery.current?.click()}
        >
          Galerie
        </Button>
      </div>
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Prendre une photo"
        hidden
        onChange={chooseFrom}
      />
      <input
        ref={gallery}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        aria-label="Choisir des photos dans la galerie"
        hidden
        onChange={chooseFrom}
      />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {photos.length}/{limit} photos
      </p>
      {isFull && <p className="text-sm">Limite de {limit} photos atteinte.</p>}
      {message && (
        <p role="alert" className="text-destructive">
          {message}
        </p>
      )}
      {photos.length > 0 && (
        <ul ref={list} className="grid grid-cols-2 gap-3">
          {photos.map((photo, index) => (
            <PhotoTile
              key={photo.id}
              photo={photo}
              number={index + 1}
              onRetry={() => void send(photo.id)}
              onRemove={() => {
                remove(index)
              }}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

interface PhotoTileProps {
  photo: DraftPhoto
  number: number
  onRetry: () => void
  onRemove: () => void
}

function PhotoTile({ photo, number, onRetry, onRemove }: PhotoTileProps) {
  const isSending = photo.status === 'processing' || photo.status === 'uploading'
  return (
    <li className="space-y-2 rounded-xl border bg-card p-2">
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md bg-raised text-center text-sm">
        {isSending && (
          <p role="status" className="text-muted-foreground">
            Envoi…
          </p>
        )}
        {photo.status === 'failed' && (
          <p role="alert" className="font-bold text-destructive">
            Échec de l’envoi
          </p>
        )}
        {photo.status === 'uploaded' && photo.previewUrl && (
          <img
            src={photo.previewUrl}
            alt={`Photo ${number}`}
            className="size-full object-contain"
          />
        )}
      </div>
      {photo.status === 'failed' && (
        <Button
          type="button"
          size="card"
          className="px-3"
          aria-label={`Réessayer l’envoi de la photo ${number}`}
          onClick={onRetry}
        >
          Réessayer
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="card"
        className="px-3"
        data-remove
        aria-label={`Retirer la photo ${number}`}
        onClick={onRemove}
      >
        Retirer
      </Button>
    </li>
  )
}
