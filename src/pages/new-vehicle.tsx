import { useCallback, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'

import { useUserId } from '@/lib/session'
import { openDraft, saveDraft, type DraftChange } from '@/lib/vehicle-draft'
import { NewVehicleDetails } from '@/pages/new-vehicle-details'
import { NewVehiclePhotos } from '@/pages/new-vehicle-photos'

/** Step 2 has its own address on the same route, so the tab stays active and Back works. */
const DETAILS_STEP = 'details'

/** Set by a change of step, so that the new step moves the focus to its heading. */
interface StepState {
  stepChange?: boolean
}

/** A new vehicle, in steps. The draft of another user starts afresh. */
export function NewVehiclePage() {
  const userId = useUserId()
  return userId ? <NewVehicleSteps key={userId} userId={userId} /> : null
}

function NewVehicleSteps({ userId }: { userId: string }) {
  const [draft, setDraft] = useState(() => openDraft(userId))
  // Uploads may end after the step is left: the draft keeps them all the same.
  const latest = useRef(draft)
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const focusHeading = (useLocation().state as StepState | null)?.stepChange === true

  // A function reads the latest draft: an answer may come after other changes.
  const change = useCallback((values: DraftChange) => {
    const next = typeof values === 'function' ? values(latest.current) : values
    latest.current = { ...latest.current, ...next }
    saveDraft(latest.current)
    setDraft(latest.current)
  }, [])

  const stepChange: StepState = { stepChange: true }

  if (params.get('etape') === DETAILS_STEP) {
    // Step 2 needs a photo: a direct address, or a draft that has lost its photos, starts at step 1.
    if (draft.photos.length === 0) return <Navigate to="/vehicules/nouveau" replace />
    return (
      <NewVehicleDetails
        draft={draft}
        onChange={change}
        focusHeading={focusHeading}
        back={
          <Link
            to="/vehicules/nouveau"
            state={stepChange}
            className="inline-block rounded-md py-3 text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            <span aria-hidden>← </span>
            Photos
          </Link>
        }
      />
    )
  }
  return (
    <NewVehiclePhotos
      draft={draft}
      onChange={change}
      focusHeading={focusHeading}
      onContinue={() => {
        void navigate({ search: `?etape=${DETAILS_STEP}` }, { state: stepChange })
      }}
    />
  )
}
