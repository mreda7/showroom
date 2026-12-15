import { useState } from 'react'

import { Page } from '@/components/page'
import { type DraftPhoto, PhotoPicker } from '@/components/photo-picker'
import { useUserId } from '@/lib/session'

export function NewVehiclePage() {
  const userId = useUserId()
  // Until the draft of the vehicle is kept (M2-US2-T4): a new draft at each visit, 4 photos.
  const [draftId] = useState(() => crypto.randomUUID())
  const [photos, setPhotos] = useState<DraftPhoto[]>([])

  return (
    <Page title="Nouveau véhicule">
      <p className="text-muted-foreground">Bientôt disponible.</p>
      {userId && (
        <PhotoPicker
          photos={photos}
          limit={4}
          draftId={draftId}
          userId={userId}
          onChange={setPhotos}
        />
      )}
    </Page>
  )
}
