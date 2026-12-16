import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { Field } from '@/components/field'
import { Page } from '@/components/page'
import { StepProgress } from '@/components/step-progress'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { readPhotoLimit } from '@/lib/photo-limit'
import { PREFILL_TIMEOUT_MS, requestPrefill } from '@/lib/prefill'
import { supabase } from '@/lib/supabase'
import { useInvalidFocus } from '@/lib/use-invalid-focus'
import { lastYear, MAX_LENGTH, parseDetails, type DetailErrors } from '@/lib/vehicle-details'
import {
  clearDraft,
  isDraftOpen,
  type DraftChange,
  type VehicleDetails,
  type VehicleDraft,
} from '@/lib/vehicle-draft'
import { explainStart, firstPackBody, startVehiclePack } from '@/lib/vehicle-pack'

const NO_CREDIT = 'Vous n’avez plus de pack disponible.'
/** Without credit, "Générer" opens the offers; the draft stays in `sessionStorage`. */
const OFFERS = '/offres'
const ANALYSING = 'Analyse de la photo…'
const SUGGESTED = 'Suggéré, à vérifier'

const MESSAGES: Record<keyof DetailErrors, () => string> = {
  year: () => `Saisissez une année entre 1900 et ${lastYear(new Date())}.`,
  mileage: () => 'Saisissez un kilométrage en chiffres, par exemple 68 000.',
  price: () => 'Saisissez un prix en euros, par exemple 17 990.',
}

interface NewVehicleDetailsProps {
  draft: VehicleDraft
  onChange: (change: DraftChange) => void
  /** After a change of step, so that a screen reader starts from the new heading. */
  focusHeading: boolean
  /** The link back to step 1. */
  back: ReactNode
}

/** `none` when the credits are read and none is left; an unreadable balance counts as `some`. */
type Credit = 'reading' | 'none' | 'some'

function useCredit(): Credit {
  const [credit, setCredit] = useState<Credit>('reading')

  useEffect(() => {
    let isCurrent = true
    // An unreadable balance enables the button: the server decides at the generation.
    void readPhotoLimit(supabase).then((answer) => {
      if (isCurrent) setCredit(answer !== 'unreadable' && answer.balance <= 0 ? 'none' : 'some')
    })
    return () => {
      isCurrent = false
    }
  }, [])

  return credit
}

/** The drafts whose pre-fill is running: the request outlives a change of step. */
const analysing = new Set<string>()

/**
 * Asks once per draft for the make and model of the first photo. The answer fills "Marque & Modèle"
 * only if the user never edited it; a failure or a timeout changes nothing and shows nothing.
 * Returns whether the analysis is running.
 */
function usePrefill(draft: VehicleDraft, onChange: (change: DraftChange) => void, credit: Credit) {
  const { userId, draftId, prefill } = draft
  const path = draft.photos[0]?.path

  useEffect(() => {
    if (credit !== 'some' || prefill || !path || analysing.has(draftId)) return
    analysing.add(draftId)
    onChange({ prefill: { status: 'requested', touched: false } })
    const signal = AbortSignal.timeout(PREFILL_TIMEOUT_MS)
    void requestPrefill(supabase, { userId, draftId, path }, signal).then((answer) => {
      analysing.delete(draftId)
      // After a sign-out, the draft is gone: the answer must not bring it back.
      if (!isDraftOpen(draftId)) return
      const suggested = answer?.slice(0, MAX_LENGTH.makeModel)
      onChange((latest) => {
        const touched = latest.prefill?.touched ?? false
        if (!suggested || touched || latest.details.makeModel !== '') {
          return { prefill: { status: 'done', touched } }
        }
        return {
          details: { ...latest.details, makeModel: suggested },
          prefill: { status: 'done', suggested, touched: false },
        }
      })
    })
  }, [credit, prefill, path, userId, draftId, onChange])

  return prefill?.status === 'requested' && analysing.has(draftId)
}

/** Step 2 of a new vehicle: optional details, kept in the draft as typed. */
export function NewVehicleDetails({ draft, onChange, focusHeading, back }: NewVehicleDetailsProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const notesId = useId()
  const noticeId = useId()
  const credit = useCredit()
  const noCredit = credit === 'none'
  const isAnalysing = usePrefill(draft, onChange, credit)
  const [errors, setErrors] = useState<DetailErrors>({})
  const form = useInvalidFocus(errors)
  const [isStarting, setIsStarting] = useState(false)
  const [startError, setStartError] = useState<string>()
  const navigate = useNavigate()
  const { details, prefill } = draft
  const isSuggested = prefill?.suggested !== undefined && !prefill.touched

  useEffect(() => {
    if (focusHeading) heading.current?.focus()
  }, [focusHeading])

  const change = (key: keyof VehicleDetails, value: string) => {
    onChange({ details: { ...details, [key]: value } })
  }

  const message = (key: keyof DetailErrors) => {
    const code = errors[key]
    return code && MESSAGES[key]()
  }

  return (
    <Page title="Détails" header={<StepProgress step={2} of={3} />} headingRef={heading}>
      {back}
      <p className="text-muted-foreground">
        Tout est facultatif — plus vous en dites, meilleure est l’annonce.
      </p>
      <form
        ref={form}
        noValidate
        className="space-y-5 pt-6"
        onSubmit={(event) => {
          event.preventDefault()
          const parsed = parseDetails(details)
          setErrors(parsed.errors)
          if (Object.keys(parsed.errors).length > 0 || isStarting) return
          if (noCredit) {
            void navigate(OFFERS)
            return
          }
          setIsStarting(true)
          setStartError(undefined)
          void startVehiclePack(supabase, firstPackBody(draft), draft.userId).then((answer) => {
            if (answer.result === 'accepted') {
              // Only now: until the answer, the same key can be sent again.
              clearDraft()
              void navigate(`/vehicules/${answer.vehicleId}`, { replace: true })
              return
            }
            setIsStarting(false)
            if (answer.result === 'no_credit') {
              void navigate(OFFERS)
              return
            }
            setStartError(explainStart(answer))
          })
        }}
      >
        <div>
          <Field
            label="Marque & Modèle"
            name="makeModel"
            placeholder="Peugeot 308"
            maxLength={MAX_LENGTH.makeModel}
            value={details.makeModel}
            hint={isSuggested ? SUGGESTED : undefined}
            onChange={(event) => {
              onChange({
                details: { ...details, makeModel: event.target.value },
                // Any edit is the user's own value: a later suggestion is discarded.
                ...(prefill && { prefill: { status: prefill.status, touched: true } }),
              })
            }}
          />
          {isAnalysing && (
            <p role="status" className="pt-2 text-sm text-muted-foreground">
              {ANALYSING}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field
            label="Année"
            name="year"
            inputMode="numeric"
            placeholder="2019"
            value={details.year}
            error={message('year')}
            onChange={(event) => {
              change('year', event.target.value)
            }}
          />
          <Field
            label="Kilométrage"
            name="mileage"
            inputMode="numeric"
            placeholder="68 000 km"
            value={details.mileage}
            error={message('mileage')}
            onChange={(event) => {
              change('mileage', event.target.value)
            }}
          />
        </div>
        <Field
          label="Boîte / Carburant"
          name="fuelGearbox"
          placeholder="Manuelle · Diesel"
          maxLength={MAX_LENGTH.fuelGearbox}
          value={details.fuelGearbox}
          onChange={(event) => {
            change('fuelGearbox', event.target.value)
          }}
        />
        <Field
          label="Prix"
          name="price"
          inputMode="numeric"
          placeholder="17 990 €"
          value={details.price}
          error={message('price')}
          onChange={(event) => {
            change('price', event.target.value)
          }}
        />
        <div className="space-y-2">
          <Label htmlFor={notesId}>Remarques rapides</Label>
          <Textarea
            id={notesId}
            name="notes"
            placeholder="Première main, carnet d’entretien à jour…"
            maxLength={MAX_LENGTH.notes}
            className="min-h-24 px-4 focus-visible:ring-ring"
            value={details.notes}
            onChange={(event) => {
              change('notes', event.target.value)
            }}
          />
        </div>

        <div className="space-y-2">
          <Button
            type="submit"
            glow={!noCredit}
            disabled={isStarting}
            aria-describedby={noCredit ? noticeId : undefined}
          >
            Générer le Pack Véhicule
          </Button>
          {noCredit && (
            <p id={noticeId} className="text-center text-sm text-muted-foreground">
              {NO_CREDIT}
            </p>
          )}
          {startError && (
            <p role="alert" className="text-center text-destructive">
              {startError}
            </p>
          )}
        </div>
      </form>
    </Page>
  )
}
