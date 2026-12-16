import { type ChangeEvent, useEffect, useId, useRef, useState } from 'react'
import { cn } from 'cn'
import { Link, useLocation } from 'react-router'

import { PublicPage } from '@/components/public-page'
import { Button, buttonVariants } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { readCampaign } from '@/lib/campaign'
import { requestDemo } from '@/lib/demo'
import { PHOTO_FAILURES } from '@/lib/photos/messages'
import { processPhoto } from '@/lib/photos/process'
import { supabase } from '@/lib/supabase'
import { type Decor, DECORS } from '@/lib/vehicle-draft'

const TITLE = 'Essayer avec 1 photo'
const REFUSED = 'Cette photo ne peut pas être utilisée. Essayez-en une autre.'

type Step =
  | { kind: 'capture'; message?: string }
  | { kind: 'processing' }
  | { kind: 'result'; url: string }
  | { kind: 'used' }
  | { kind: 'cap' }
  | { kind: 'failed' }

interface Photo {
  blob: Blob
  /** A local address of the prepared photo, for its thumbnail. */
  url: string
}

function SignUpLink() {
  return (
    <Button asChild glow className="mt-6">
      <Link to="/inscription">Créer mon compte</Link>
    </Button>
  )
}

/** A blocked demo: why, and the way to an account. */
function Blocked({ text }: { text: string }) {
  return (
    <>
      <p className="mt-4 text-muted-foreground">{text}</p>
      <SignUpLink />
    </>
  )
}

/** The demo of a visitor without an account: one photo, one decor, one watermarked preview. */
export function DemoPage() {
  const [step, setStep] = useState<Step>({ kind: 'capture' })
  const [photo, setPhoto] = useState<Photo>()
  const [preparing, setPreparing] = useState(false)
  const [decor, setDecor] = useState<Decor>()
  const request = useRef<AbortController>(undefined)
  const { search } = useLocation()
  const decorHeading = useId()
  const inputId = useId()

  // The thumbnail of the last photo is freed when it is replaced, and when the page closes.
  const thumbnail = photo?.url
  useEffect(
    () => () => {
      if (thumbnail) URL.revokeObjectURL(thumbnail)
    },
    [thumbnail],
  )
  useEffect(() => () => request.current?.abort(), [])

  async function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // The same file can be chosen again.
    event.target.value = ''
    if (!file) return
    setPreparing(true)
    setStep({ kind: 'capture' })
    const prepared = await processPhoto(file)
    setPreparing(false)
    if (!prepared.ok) {
      setPhoto(undefined)
      setStep({ kind: 'capture', message: PHOTO_FAILURES[prepared.reason] })
      return
    }
    setPhoto({ blob: prepared.blob, url: URL.createObjectURL(prepared.blob) })
  }

  async function send() {
    if (!photo || !decor) return
    setStep({ kind: 'processing' })
    const controller = new AbortController()
    request.current = controller
    const answer = await requestDemo(
      supabase,
      photo.blob,
      decor,
      controller.signal,
      readCampaign(search),
    )
    if (controller.signal.aborted) return
    if (answer.result === 'preview') setStep({ kind: 'result', url: answer.url })
    else if (answer.result === 'refused') {
      setPhoto(undefined)
      setStep({ kind: 'capture', message: REFUSED })
    } else setStep({ kind: answer.result })
  }

  // One page for every step, so that a new step moves the focus to its title.
  if (step.kind === 'result') {
    return (
      <PublicPage title="Votre aperçu" focusKey={step.kind}>
        <img
          src={step.url}
          alt="Aperçu avec filigrane"
          className="mt-4 w-full rounded-xl border bg-raised"
        />
        <p className="mt-4">
          Créez votre compte pour obtenir vos photos sans filigrane, avec votre logo, et votre
          annonce.
        </p>
        <SignUpLink />
      </PublicPage>
    )
  }
  if (step.kind === 'used') {
    return (
      <PublicPage title="Vous avez déjà utilisé votre essai" focusKey={step.kind}>
        <Blocked text="Un essai par jour depuis une même connexion." />
      </PublicPage>
    )
  }
  if (step.kind === 'cap') {
    return (
      <PublicPage title="Les essais du jour sont épuisés" focusKey={step.kind}>
        <Blocked text="Revenez demain, ou créez votre compte." />
      </PublicPage>
    )
  }
  if (step.kind === 'failed') {
    return (
      <PublicPage title={TITLE} focusKey={step.kind}>
        <p role="alert" className="mt-4">
          L’aperçu n’a pas pu être créé. Votre essai n’est pas utilisé.
        </p>
        <Button
          variant="outline"
          className="mt-6"
          onClick={() => {
            setStep({ kind: 'capture' })
          }}
        >
          Réessayer
        </Button>
      </PublicPage>
    )
  }

  const processing = step.kind === 'processing'
  return (
    <PublicPage title={TITLE} focusKey={step.kind} className="justify-start">
      <section className="mt-6 space-y-3">
        <input
          id={inputId}
          type="file"
          accept="image/*"
          disabled={processing}
          onChange={(event) => void choosePhoto(event)}
          className="peer sr-only"
        />
        <label
          htmlFor={inputId}
          className={cn(
            buttonVariants({ variant: 'outline' }),
            'cursor-pointer peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring peer-disabled:pointer-events-none peer-disabled:opacity-50',
          )}
        >
          Choisir une photo
        </label>
        {photo && (
          <img
            src={photo.url}
            alt="Photo choisie"
            className="mx-auto max-h-48 rounded-xl border object-contain"
          />
        )}
        {step.kind === 'capture' && step.message && (
          <p role="alert" className="text-destructive">
            {step.message}
          </p>
        )}
      </section>

      <section aria-labelledby={decorHeading} className="mt-6 space-y-3">
        <h2 id={decorHeading} className="text-xl">
          Décor
        </h2>
        <RadioGroup
          aria-labelledby={decorHeading}
          value={decor ?? ''}
          disabled={processing}
          onValueChange={(value) => {
            setDecor(DECORS.find((option) => option.value === value)?.value)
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

      <p className="mt-6 text-sm text-muted-foreground">
        Votre photo est envoyée à nos prestataires d’intelligence artificielle (OpenAI et Photoroom)
        pour créer l’aperçu. Nous ne gardons ni la photo ni l’aperçu plus de 24 heures. Ne
        photographiez pas de personnes.{' '}
        <Link
          to="/confidentialite"
          className="inline-block py-0.5 text-foreground underline underline-offset-4"
        >
          Politique de confidentialité
        </Link>
      </p>

      {processing && (
        <p role="status" className="mt-4">
          Création de l’aperçu…
        </p>
      )}
      <Button
        glow
        className="mt-6"
        disabled={processing || preparing || !photo || !decor}
        onClick={() => void send()}
      >
        Créer l’aperçu
      </Button>
    </PublicPage>
  )
}
