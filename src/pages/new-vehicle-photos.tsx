import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { Page } from '@/components/page'
import { type DraftPhoto, PhotoPicker } from '@/components/photo-picker'
import { StepProgress } from '@/components/step-progress'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { usePhotoLimit } from '@/lib/photo-limit'
import { signRawPhoto } from '@/lib/raw-uploads'
import { supabase } from '@/lib/supabase'
import { useOnline } from '@/lib/use-online'
import { DECORS, type VehicleDraft } from '@/lib/vehicle-draft'

const OFFLINE =
  'Vous êtes hors ligne. Les photos seront envoyées quand vous réessaierez, une fois connecté.'
const GONE = (count: number) =>
  count === 1
    ? 'Une photo n’existe plus, ajoutez-la de nouveau.'
    : `${count} photos n’existent plus, ajoutez-les de nouveau.`

interface NewVehiclePhotosProps {
  draft: VehicleDraft
  /** Stable: the draft keeps every change, even after this step is left. */
  onChange: (change: Partial<VehicleDraft>) => void
  onContinue: () => void
  /** After a change of step, so that a screen reader starts from the new heading. */
  focusHeading: boolean
}

const keptPhotos = (photos: DraftPhoto[]) =>
  photos.flatMap(({ id, path, status }) => (status === 'uploaded' && path ? [{ id, path }] : []))

/** Why "Continuer" is disabled, or nothing. */
function blocker(photos: DraftPhoto[] | undefined, restoreFailed: boolean): string | undefined {
  if (restoreFailed) return 'Réessayez la récupération des photos.'
  if (!photos) return 'Attendez la récupération des photos.'
  if (photos.some(({ status }) => status === 'failed')) {
    return 'Réessayez ou retirez la photo en échec.'
  }
  if (photos.some(({ status }) => status === 'processing' || status === 'uploading')) {
    return 'Attendez la fin de l’envoi des photos.'
  }
  if (photos.length === 0) return 'Ajoutez au moins une photo.'
  return undefined
}

/** Step 1 of a new vehicle: the photos, the decor and the plate. */
export function NewVehiclePhotos({
  draft,
  onChange,
  onContinue,
  focusHeading,
}: NewVehiclePhotosProps) {
  const limit = usePhotoLimit()
  const isOnline = useOnline()
  const heading = useRef<HTMLHeadingElement>(null)
  const decorHeading = useId()
  const plateId = useId()
  const plateHelp = useId()
  const hint = useId()
  // The stored photos, at the opening of the step. Undefined while their thumbnails are signed.
  const [stored] = useState(draft.photos)
  const [photos, setPhotos] = useState<DraftPhoto[] | undefined>(() =>
    stored.length === 0 ? [] : undefined,
  )
  const [restoreFailed, setRestoreFailed] = useState(false)
  const [restoreAttempt, setRestoreAttempt] = useState(0)
  const [goneCount, setGoneCount] = useState(0)

  useEffect(() => {
    if (focusHeading) heading.current?.focus()
  }, [focusHeading])

  const changePhotos = useCallback(
    (next: DraftPhoto[]) => {
      setPhotos(next)
      onChange({ photos: keptPhotos(next) })
    },
    [onChange],
  )

  const isRestoring = photos === undefined
  useEffect(() => {
    // Without network, signing would fail and drop every photo.
    if (!isRestoring || !isOnline) return
    let isCurrent = true
    void Promise.all(
      stored.map(async ({ id, path }) => ({
        id,
        path,
        signed: await signRawPhoto(supabase, path),
      })),
    ).then((photos) => {
      if (!isCurrent) return
      // A photo that may still exist is never dropped: the draft stays as it is until a retry.
      if (photos.some(({ signed }) => signed.result === 'unreachable')) {
        setRestoreFailed(true)
        return
      }
      // A photo that Storage no longer holds is gone: the cleanup of old uploads removed it.
      const kept = photos.flatMap(({ id, path, signed }) =>
        signed.result === 'signed'
          ? [{ id, path, previewUrl: signed.url, status: 'uploaded' as const }]
          : [],
      )
      // A rerun after going back online restores without a click on "Réessayer".
      setRestoreFailed(false)
      setGoneCount(photos.length - kept.length)
      changePhotos(kept)
    })
    return () => {
      isCurrent = false
    }
  }, [isRestoring, isOnline, stored, changePhotos, restoreAttempt])

  const reason = blocker(photos, restoreFailed)

  return (
    <Page
      title="Nouveau véhicule"
      header={<StepProgress step={1} of={3} />}
      headingRef={heading}
      className="space-y-6"
    >
      <p className="text-muted-foreground">{`1 à ${limit} photos du véhicule.`}</p>
      <div role="status">
        {!isOnline && <p className="rounded-xl border bg-raised p-4 text-sm">{OFFLINE}</p>}
        {goneCount > 0 && (
          <p className="rounded-xl border bg-raised p-4 text-sm">{GONE(goneCount)}</p>
        )}
      </div>

      {photos ? (
        <PhotoPicker
          photos={photos}
          limit={limit}
          draftId={draft.draftId}
          userId={draft.userId}
          onChange={changePhotos}
        />
      ) : restoreFailed ? (
        <div className="space-y-4">
          <p role="alert" className="text-destructive">
            Impossible de récupérer vos photos.
          </p>
          <Button
            type="button"
            variant="outline"
            size="card"
            onClick={() => {
              setRestoreFailed(false)
              setRestoreAttempt((count) => count + 1)
            }}
          >
            Réessayer
          </Button>
        </div>
      ) : (
        <p role="status" className="text-muted-foreground">
          Récupération des photos…
        </p>
      )}

      <section aria-labelledby={decorHeading} className="space-y-3">
        <h2 id={decorHeading} className="text-xl">
          Décor
        </h2>
        <RadioGroup
          aria-labelledby={decorHeading}
          value={draft.decor}
          onValueChange={(value) => {
            const decor = DECORS.find((option) => option.value === value)
            if (decor) onChange({ decor: decor.value })
          }}
          className="gap-2"
        >
          {DECORS.map(({ value, label }) => (
            <Label
              key={value}
              htmlFor={`${decorHeading}-${value}`}
              className="min-h-12 cursor-pointer justify-between rounded-xl border-2 bg-card px-4 py-3 text-base has-data-[state=checked]:border-primary has-data-[state=checked]:bg-selected"
            >
              {label}
              <RadioGroupItem id={`${decorHeading}-${value}`} value={value} className="size-5" />
            </Label>
          ))}
        </RadioGroup>
      </section>

      <div className="flex items-center justify-between gap-4 rounded-xl border bg-card p-4">
        <div className="space-y-1">
          <Label htmlFor={plateId} className="text-base">
            Masquer la plaque avec mon logo
          </Label>
          <p id={plateHelp} className="text-sm text-muted-foreground">
            Sans logo, le nom du garage est utilisé.
          </p>
        </div>
        <Switch
          id={plateId}
          checked={draft.maskPlate}
          aria-describedby={plateHelp}
          onCheckedChange={(maskPlate) => {
            onChange({ maskPlate })
          }}
        />
      </div>

      <div className="space-y-2">
        <Button
          type="button"
          glow={!reason}
          disabled={Boolean(reason)}
          aria-describedby={reason ? hint : undefined}
          onClick={onContinue}
        >
          Continuer
        </Button>
        {reason && (
          <p id={hint} className="text-center text-sm text-muted-foreground">
            {reason}
          </p>
        )}
      </div>
    </Page>
  )
}
