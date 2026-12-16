import { ArrowLeft, Car, LoaderCircle } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { CopyListing } from '@/components/copy-listing'
import { DeleteVehicleButton } from '@/components/delete-vehicle-button'
import { Page } from '@/components/page'
import { StepProgress } from '@/components/step-progress'
import { TextLink } from '@/components/text-link'
import { Button } from '@/components/ui/button'
import { VehicleDownloads } from '@/components/vehicle-downloads'
import { readGarageProfile } from '@/lib/garage'
import { isPhotoExpired } from '@/lib/photo-expiry'
import { useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import {
  explainStart,
  formatDay,
  readVehicle,
  signPackPhoto,
  startVehiclePack,
  type Vehicle,
} from '@/lib/vehicle-pack'

const IS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const READ_EVERY_MS = 2000
/** Without network, the reads slow down until one succeeds. */
const READ_OFFLINE_EVERY_MS = 5000
/** After this many unreadable answers in a row, the reads stop and the screen offers a retry. */
const MAX_UNREADABLE = 3

const LOADING = 'Génération en cours...'
const LOST =
  'Connexion perdue. La génération continue : le résultat s’affichera dès le retour du réseau.'
const UNREADABLE = 'Impossible d’afficher l’état de la génération pour le moment.'
const NOT_FOUND = 'Véhicule introuvable.'
const PHONE_HINT = 'Ajoutez votre numéro de téléphone à votre profil pour l’inclure dans l’annonce.'

/** `missing` for a wrong address and for a vehicle that the user cannot read, alike. */
type Shown = Vehicle | 'missing' | undefined

/** The result of a generation, at `/vehicules/:id`. Another ID starts afresh. */
export function VehicleResultPage() {
  const { id = '' } = useParams()
  return <VehicleResult key={id} id={id} />
}

/**
 * Reads the vehicle every 2 s while it is processing, every 5 s while the network is lost, and stops
 * on a final status or when the page is left. `lost` until a read succeeds. `unreadable` after a few
 * refused reads in a row: the reads stop until `retry`.
 */
function useVehicle(id: string): {
  vehicle: Shown
  lost: boolean
  unreadable: boolean
  retry: () => void
} {
  const isValid = IS_UUID.test(id)
  const [vehicle, setVehicle] = useState<Shown>(isValid ? undefined : 'missing')
  const [lost, setLost] = useState(() => !navigator.onLine)
  const [unreadable, setUnreadable] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const goOffline = () => {
      setLost(true)
    }
    window.addEventListener('offline', goOffline)
    return () => {
      window.removeEventListener('offline', goOffline)
    }
  }, [])

  useEffect(() => {
    if (!isValid) return
    let isCurrent = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let unreadableInARow = 0
    const read = async () => {
      const answer = await readVehicle(supabase, id)
      if (!isCurrent) return
      unreadableInARow = answer === 'unreadable' ? unreadableInARow + 1 : 0
      if (unreadableInARow >= MAX_UNREADABLE) {
        setUnreadable(true)
        return
      }
      if (answer === 'network') {
        setLost(true)
      } else if (answer !== 'unreadable') {
        setLost(false)
        setVehicle(answer)
        if (answer === 'missing' || answer.status !== 'processing') return
      }
      const isOffline = answer === 'network' || !navigator.onLine
      timer = setTimeout(() => void read(), isOffline ? READ_OFFLINE_EVERY_MS : READ_EVERY_MS)
    }
    void read()
    return () => {
      isCurrent = false
      clearTimeout(timer)
    }
  }, [id, isValid, attempt])

  const retry = () => {
    setUnreadable(false)
    setAttempt((count) => count + 1)
  }

  return { vehicle, lost, unreadable, retry }
}

/** Back to the list, first in reading order. */
const BACK = (
  <Link
    to="/vehicules"
    className="-ml-2 inline-flex min-h-6 items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
  >
    <ArrowLeft aria-hidden className="size-4" />
    Mes véhicules
  </Link>
)

function VehicleResult({ id }: { id: string }) {
  const { vehicle, lost, unreadable, retry } = useVehicle(id)
  const heading = useRef<HTMLHeadingElement>(null)
  const view =
    vehicle === undefined ? 'processing' : vehicle === 'missing' ? 'missing' : vehicle.status
  const shownView = useRef(view)

  // A screen reader starts again from the heading when the state changes.
  useEffect(() => {
    if (shownView.current === view) return
    shownView.current = view
    heading.current?.focus()
  }, [view])

  if (vehicle === 'missing') {
    return (
      <Page title="Résultat" header={BACK} headingRef={heading}>
        <p role="status">{NOT_FOUND}</p>
        <TextLink to="/vehicules/nouveau">Préparer un véhicule</TextLink>
      </Page>
    )
  }

  return (
    <Page
      title="Résultat"
      header={
        <>
          {BACK}
          <StepProgress step={3} of={3} />
        </>
      }
      headingRef={heading}
    >
      <p className="text-muted-foreground">{vehicle?.title ?? 'Véhicule'}</p>
      {unreadable && view === 'processing' && (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm">
          <p>{UNREADABLE}</p>
          <Button variant="outline" onClick={retry}>
            Réessayer
          </Button>
        </div>
      )}
      {!unreadable && lost && view === 'processing' && (
        <p role="alert" className="rounded-xl border p-4 text-sm">
          {LOST}
        </p>
      )}
      {view === 'processing' && <Processing />}
      {vehicle?.status === 'completed' && <CompletedPack vehicle={vehicle} />}
      {vehicle?.status === 'failed' && <FailedPack id={vehicle.id} />}
      {vehicle && vehicle.status !== 'processing' && (
        <div className="pt-6">
          <DeleteVehicleButton vehicleId={vehicle.id} />
        </div>
      )}
    </Page>
  )
}

function Processing() {
  return (
    <>
      <div className="flex flex-col items-center gap-4 py-16">
        <LoaderCircle aria-hidden className="size-12 animate-spin text-primary" />
        <p role="status" className="text-muted-foreground">
          {LOADING}
        </p>
      </div>
      <TextLink to="/vehicules/nouveau">Traiter un autre véhicule</TextLink>
    </>
  )
}

/** The photos of each position, before and after, as signed when the pack is shown. */
function usePhotoUrls({ id, originalPhotos, generatedPhotos }: Vehicle) {
  const [urls, setUrls] = useState<{ before?: string; after?: string }[]>([])

  useEffect(() => {
    let isCurrent = true
    void Promise.all(
      originalPhotos.map(async (path, index) => {
        const output = generatedPhotos[index]
        const [before, after] = await Promise.all([
          signPackPhoto(supabase, 'raw-uploads', path),
          output ? signPackPhoto(supabase, 'showroom-outputs', output) : undefined,
        ])
        return { before, after }
      }),
    ).then((signed) => {
      if (isCurrent) setUrls(signed)
    })
    return () => {
      isCurrent = false
    }
    // The paths of a completed vehicle never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return urls
}

/** True only when the profile is read and holds no phone. */
function useMissingPhone() {
  const [isMissing, setIsMissing] = useState(false)

  useEffect(() => {
    let isCurrent = true
    void readGarageProfile(supabase).then((profile) => {
      if (isCurrent) setIsMissing(profile !== 'unreadable' && profile.phone === null)
    })
    return () => {
      isCurrent = false
    }
  }, [])

  return isMissing
}

/** A named part of the listing: a region with its heading. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="space-y-1">
      <h2 id={id} className="text-sm text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  )
}

/** The photos before and after, their downloads and the day until which they stay. */
function PackPhotos({ vehicle }: { vehicle: Vehicle }) {
  const urls = usePhotoUrls(vehicle)
  const { photosExpireAt } = vehicle

  return (
    <>
      <ul className="space-y-4">
        {vehicle.originalPhotos.map((path, index) => {
          const number = index + 1
          const { before, after } = urls[index] ?? {}
          return (
            <li key={path} className="grid grid-cols-2 gap-2">
              <figure className="space-y-1">
                {before && (
                  <img
                    src={before}
                    alt={`Avant : photo ${number}`}
                    className="aspect-4/3 w-full rounded-lg object-cover"
                  />
                )}
                <figcaption className="text-xs text-muted-foreground">Avant</figcaption>
              </figure>
              <figure className="space-y-1">
                {after && (
                  <img
                    src={after}
                    alt={`Après : photo ${number}`}
                    className="aspect-4/3 w-full rounded-lg object-cover"
                  />
                )}
                <figcaption className="text-xs text-muted-foreground">Après</figcaption>
              </figure>
            </li>
          )
        })}
      </ul>
      <VehicleDownloads paths={vehicle.generatedPhotos} />
      {photosExpireAt && (
        <p className="text-sm text-muted-foreground">
          {`Photos disponibles jusqu’au ${formatDay(photosExpireAt)}`}
        </p>
      )}
    </>
  )
}

/** In place of the photos once they expired: Storage no longer serves them. */
function ExpiredPhotos() {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-muted-foreground">
      <Car aria-hidden="true" className="size-8" />
      <p>Photos expirées</p>
    </div>
  )
}

function CompletedPack({ vehicle }: { vehicle: Vehicle }) {
  const isPhoneMissing = useMissingPhone()
  const { adCopy } = vehicle

  return (
    <div className="space-y-6 pt-4">
      {isPhotoExpired(vehicle.photosExpireAt, new Date()) ? (
        <ExpiredPhotos />
      ) : (
        <PackPhotos vehicle={vehicle} />
      )}
      {adCopy && (
        <div className="space-y-4">
          <Section title="Titre">
            <p>{adCopy.title}</p>
          </Section>
          <Section title="Présentation">
            <p>{adCopy.hook}</p>
          </Section>
          <Section title="Points clés">
            <ul className="list-disc space-y-1 pl-5">
              {adCopy.bullets.map((bullet, index) => (
                <li key={index}>{bullet}</li>
              ))}
            </ul>
          </Section>
          <Section title="Contact">
            <p>{adCopy.callToAction}</p>
          </Section>
          <CopyListing adCopy={adCopy} />
        </div>
      )}
      {isPhoneMissing && (
        <div className="rounded-xl border p-4 text-sm">
          <p>{PHONE_HINT}</p>
          <TextLink to="/vehicules" className="mx-0 mt-1 px-0">
            Compléter mon profil
          </TextLink>
        </div>
      )}
    </div>
  )
}

function FailedPack({ id }: { id: string }) {
  const userId = useUserId()
  const navigate = useNavigate()
  // One key per failed vehicle shown: a retry after a lost answer gets the same new vehicle.
  const [key] = useState(() => crypto.randomUUID())
  const [isStarting, setIsStarting] = useState(false)
  const [error, setError] = useState<{ message: string; isGone: boolean }>()

  const retry = () => {
    if (!userId || isStarting) return
    setIsStarting(true)
    setError(undefined)
    void startVehiclePack(supabase, { idempotencyKey: key, retryOf: id }, userId).then((answer) => {
      if (answer.result === 'accepted') {
        void navigate(`/vehicules/${answer.vehicleId}`)
        return
      }
      setIsStarting(false)
      setError({ message: explainStart(answer), isGone: answer.result === 'photos_gone' })
    })
  }

  return (
    <div className="space-y-4 pt-4">
      <p role="status">
        <span>La génération a échoué.</span> <span>Votre crédit vous a été rendu.</span>
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
      {error?.isGone ? (
        <TextLink to="/vehicules/nouveau">Préparer un véhicule</TextLink>
      ) : (
        <Button glow disabled={isStarting} onClick={retry}>
          Réessayer
        </Button>
      )}
      <TextLink to="/vehicules/nouveau">Traiter un autre véhicule</TextLink>
    </div>
  )
}
