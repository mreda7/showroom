import { Car } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'

import { Loading } from '@/components/loading'
import { RequestButton } from '@/components/request-button'
import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/monitoring'
import { supabase } from '@/lib/supabase'
import { formatDay } from '@/lib/vehicle-pack'
import {
  readVehicles,
  signThumbnails,
  type Cursor,
  type VehiclePage,
  type VehicleSummary,
} from '@/lib/vehicle-list'

interface Listed {
  vehicles: VehicleSummary[]
  next?: Cursor
}

/** The signed URLs of the thumbnails of a page, in one request, by vehicle. */
async function signPage({ vehicles }: VehiclePage): Promise<Map<string, string>> {
  const paths = vehicles.flatMap(({ thumbnailPath }) => (thumbnailPath ? [thumbnailPath] : []))
  const signed = await signThumbnails(supabase, paths)
  return new Map(
    vehicles.flatMap(({ id, thumbnailPath }) => {
      const url = thumbnailPath && signed.get(thumbnailPath)
      return url ? [[id, url]] : []
    }),
  )
}

/** A page, or nothing when the read failed. A refused read is reported, a lost network is not. */
const readPage = (after?: Cursor) =>
  readVehicles(supabase, after, (detail) => {
    reportError(new Error(`Unreadable vehicles: ${detail}`))
  })
    .catch(() => 'unreadable' as const)
    .then((read) => (typeof read === 'string' ? undefined : read))

/** The vehicles of the signed-in user, newest first, 20 at a time. */
export function VehicleList() {
  const headingId = useId()
  const [list, setList] = useState<Listed | 'unreadable'>()
  const [attempt, setAttempt] = useState(0)
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  const [focusId, setFocusId] = useState<string>()
  const firstNew = useRef<HTMLLIElement>(null)

  const addUrls = (page: VehiclePage) =>
    signPage(page).then((signed) => {
      setUrls((current) => new Map([...current, ...signed]))
    })

  useEffect(() => {
    let isCurrent = true
    void readPage().then((page) => {
      if (!isCurrent) return
      if (!page) {
        setList('unreadable')
        return
      }
      setList(page)
      void addUrls(page)
    })
    return () => {
      isCurrent = false
    }
  }, [attempt])

  useEffect(() => {
    firstNew.current?.focus()
  }, [focusId])

  async function showMore(after: Cursor) {
    setMore('loading')
    const page = await readPage(after)
    if (!page) {
      setMore('failed')
      return
    }
    setMore('idle')
    setList((current) =>
      typeof current === 'object'
        ? { vehicles: [...current.vehicles, ...page.vehicles], next: page.next }
        : current,
    )
    setFocusId(page.vehicles[0]?.id)
    void addUrls(page)
  }

  return (
    <section aria-labelledby={headingId} className="space-y-3 pt-6">
      <h2 id={headingId} className="sr-only">
        Vos véhicules
      </h2>
      {list === undefined && <Loading />}
      {list === 'unreadable' && (
        <div className="space-y-4">
          <p role="alert" className="text-destructive">
            Impossible d’afficher vos véhicules.
          </p>
          <Button
            type="button"
            variant="outline"
            size="card"
            onClick={() => {
              setList(undefined)
              setAttempt((count) => count + 1)
            }}
          >
            Réessayer
          </Button>
        </div>
      )}
      {typeof list === 'object' && list.vehicles.length === 0 && (
        <div className="space-y-2 rounded-xl border-2 border-dashed p-6 text-center">
          <p className="text-muted-foreground">Aucun véhicule pour l’instant.</p>
          <Link
            to="/vehicules/nouveau"
            className="inline-block rounded-md px-2 py-1 font-bold text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            Traitez le premier <span aria-hidden="true">→</span>
          </Link>
        </div>
      )}
      {typeof list === 'object' && list.vehicles.length > 0 && (
        <ul className="space-y-2">
          {list.vehicles.map((vehicle) => (
            <VehicleRow
              key={vehicle.id}
              ref={vehicle.id === focusId ? firstNew : undefined}
              vehicle={vehicle}
              url={urls.get(vehicle.id)}
            />
          ))}
        </ul>
      )}
      {more === 'failed' && (
        <p role="alert" className="text-destructive">
          Impossible de charger la suite.
        </p>
      )}
      {typeof list === 'object' && list.next && (
        <RequestButton
          type="button"
          variant="outline"
          size="card"
          pending={more === 'loading'}
          pendingText="Chargement…"
          onClick={() => {
            if (list.next) void showMore(list.next)
          }}
        >
          Afficher plus
        </RequestButton>
      )}
    </section>
  )
}

interface VehicleRowProps {
  vehicle: VehicleSummary
  url: string | undefined
  ref?: React.Ref<HTMLLIElement>
}

function VehicleRow({ vehicle, url, ref }: VehicleRowProps) {
  const [brokenUrl, setBrokenUrl] = useState<string>()
  const shown = url !== undefined && url !== brokenUrl

  return (
    <li
      ref={ref}
      tabIndex={-1}
      className="rounded-xl border bg-card outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
    >
      <Link
        to={`/vehicules/${vehicle.id}`}
        className="flex items-center gap-3 rounded-xl p-3 outline-none hover:bg-raised focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-raised text-muted-foreground">
          {shown ? (
            <img
              src={url}
              alt=""
              loading="lazy"
              width={64}
              height={64}
              className="size-full object-cover"
              onError={() => {
                setBrokenUrl(url)
              }}
            />
          ) : (
            <Car aria-hidden="true" className="size-6" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-bold break-words">{vehicle.title ?? 'Véhicule sans titre'}</p>
          {/* Keeps the title and the day apart in the text of the link. */}{' '}
          <p className="text-sm text-muted-foreground">
            <time dateTime={vehicle.createdAt}>{formatDay(vehicle.createdAt)}</time>
            {' · '}
            <span>{vehicle.label}</span>
          </p>
        </div>
      </Link>
    </li>
  )
}
