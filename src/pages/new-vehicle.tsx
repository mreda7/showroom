import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { Page } from '@/components/page'
import { StepProgress } from '@/components/step-progress'
import { useUserId } from '@/lib/session'
import { openDraft, saveDraft, type VehicleDraft } from '@/lib/vehicle-draft'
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

  const change = useCallback((values: Partial<VehicleDraft>) => {
    latest.current = { ...latest.current, ...values }
    saveDraft(latest.current)
    setDraft(latest.current)
  }, [])

  const stepChange: StepState = { stepChange: true }

  if (params.get('etape') === DETAILS_STEP) {
    return <DetailsStep focusHeading={focusHeading} back={stepChange} />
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

/** Until the details of the vehicle (M2-US2-T5). */
function DetailsStep({ focusHeading, back }: { focusHeading: boolean; back: StepState }) {
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (focusHeading) heading.current?.focus()
  }, [focusHeading])

  return (
    <Page title="Détails" header={<StepProgress step={2} of={3} />} headingRef={heading}>
      <Link
        to="/vehicules/nouveau"
        state={back}
        className="inline-block rounded-md py-3 text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        Photos
      </Link>
      <p className="text-muted-foreground">Bientôt disponible.</p>
    </Page>
  )
}
