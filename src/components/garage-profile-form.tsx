import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react'

import { Field } from '@/components/field'
import { Loading } from '@/components/loading'
import { RequestButton } from '@/components/request-button'
import { Button } from '@/components/ui/button'
import { checkGarageName } from '@/lib/account-fields'
import { explain } from '@/lib/account-messages'
import {
  readGarageProfile,
  saveGarageProfile,
  signLogo,
  uploadGarageLogo,
  type GarageProfile,
} from '@/lib/garage'
import { INVALID_PHONE, normalizePhone } from '@/lib/phone'
import { useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'
import { useInvalidFocus } from '@/lib/use-invalid-focus'

const REFUSED_LOGO = 'Choisissez une image PNG ou JPG de 2 Mo au maximum.'

/** Name, phone and logo of the garage of the signed-in user. */
export function GarageProfileForm() {
  const headingId = useId()
  const [profile, setProfile] = useState<GarageProfile | 'unreadable'>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let isCurrent = true
    void readGarageProfile(supabase)
      .catch(() => 'unreadable' as const)
      .then((read) => {
        if (isCurrent) setProfile(read)
      })
    return () => {
      isCurrent = false
    }
  }, [attempt])

  return (
    <section aria-labelledby={headingId} className="space-y-3 pt-6">
      <h2 id={headingId} className="text-xl">
        Profil garage
      </h2>
      <div className="rounded-xl border bg-card p-5">
        {profile === undefined && <Loading />}
        {profile === 'unreadable' && (
          <div className="space-y-4">
            <p role="alert" className="text-destructive">
              Impossible d’afficher votre profil.
            </p>
            <Button
              type="button"
              variant="outline"
              size="card"
              onClick={() => {
                setProfile(undefined)
                setAttempt((count) => count + 1)
              }}
            >
              Réessayer
            </Button>
          </div>
        )}
        {typeof profile === 'object' && <ProfileFields profile={profile} />}
      </div>
    </section>
  )
}

interface Errors {
  garageName?: string
  phone?: string
  /** Not about a field. */
  form?: string
}

function ProfileFields({ profile }: { profile: GarageProfile }) {
  const userId = useUserId() ?? ''
  const [name, setName] = useState(profile.garageName ?? '')
  const [phone, setPhone] = useState(profile.phone ?? '')
  const [errors, setErrors] = useState<Errors>({})
  const form = useInvalidFocus(errors)
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(false)

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const garageName = name.trim()
    const normalized = normalizePhone(phone)
    const invalid = {
      garageName: checkGarageName(garageName),
      phone: normalized === 'invalid' ? INVALID_PHONE : undefined,
    }
    setErrors(invalid)
    setSaved(false)
    if (invalid.garageName || normalized === 'invalid') return

    setPending(true)
    const answer = await saveGarageProfile(supabase, { garageName, phone: normalized }, userId)
    setPending(false)
    if (answer.result === 'accepted') {
      setName(garageName)
      setPhone(normalized ?? '')
      setSaved(true)
    } else {
      setErrors({ form: explain(answer) })
    }
  }

  return (
    <form
      ref={form}
      noValidate
      className="space-y-5"
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      <LogoPicker initialPath={profile.logoPath} userId={userId} />
      <Field
        label="Nom du garage"
        name="garageName"
        autoComplete="organization"
        value={name}
        error={errors.garageName}
        onChange={(event) => {
          setName(event.target.value)
          setSaved(false)
        }}
      />
      <Field
        label="Téléphone"
        name="phone"
        type="tel"
        autoComplete="tel"
        value={phone}
        error={errors.phone}
        onChange={(event) => {
          setPhone(event.target.value)
          setSaved(false)
        }}
      />
      {errors.form && (
        <p role="alert" className="text-destructive">
          {errors.form}
        </p>
      )}
      {saved && (
        <p role="status" className="text-primary">
          Profil enregistré.
        </p>
      )}
      <RequestButton size="card" pending={pending} pendingText="Enregistrement en cours…">
        Enregistrer
      </RequestButton>
    </form>
  )
}

/** The logo is stored as soon as it is chosen, apart from the other fields. */
function LogoPicker({ initialPath, userId }: { initialPath: string | null; userId: string }) {
  const input = useRef<HTMLInputElement>(null)
  // A new object at each upload: the same path holds a new file, which needs a new URL.
  const [logo, setLogo] = useState(initialPath ? { path: initialPath } : undefined)
  const [url, setUrl] = useState<string>()
  const [brokenUrl, setBrokenUrl] = useState<string>()
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!logo) return
    let isCurrent = true
    void signLogo(supabase, logo.path).then((signed) => {
      if (isCurrent) setUrl(signed)
    })
    return () => {
      isCurrent = false
    }
  }, [logo])

  async function upload(file: File) {
    setError(undefined)
    setUploading(true)
    const answer = await uploadGarageLogo(supabase, file, userId)
    setUploading(false)
    if (answer.result === 'accepted') setLogo({ path: answer.path })
    else if (answer.result === 'refused') setError(REFUSED_LOGO)
    else setError(explain(answer))
  }

  const shown = url !== undefined && url !== brokenUrl

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-4">
        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-raised text-sm text-muted-foreground">
          {shown ? (
            <img
              src={url}
              alt="Logo du garage"
              className="size-full object-contain"
              onError={() => {
                setBrokenUrl(url)
              }}
            />
          ) : (
            'Logo'
          )}
        </div>
        <div className="min-w-0 flex-1">
          <RequestButton
            type="button"
            variant="outline"
            size="card"
            className="px-4 whitespace-normal"
            pending={uploading}
            pendingText="Envoi en cours…"
            onClick={() => input.current?.click()}
          >
            {logo ? 'Remplacer mon logo' : 'Ajouter mon logo'}
          </RequestButton>
        </div>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg"
          aria-label="Choisir le logo du garage"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            // The same file can then be chosen again.
            event.currentTarget.value = ''
            if (file) void upload(file)
          }}
        />
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
