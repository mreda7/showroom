import { useState, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { supabase } from '@/lib/supabase'
import { deleteVehicle, explainDeletion } from '@/lib/vehicle-deletion'

/** What the list reads after a deletion, to say so. */
export interface DeletedState {
  vehicleDeleted: true
}

/**
 * "Supprimer le véhicule", then a confirmation. Once deleted, the list opens and says so; otherwise the
 * dialog closes and the page says why. While deleting, the dialog cannot close.
 */
export function DeleteVehicleButton({ vehicleId }: { vehicleId: string }) {
  const navigate = useNavigate()
  const [isOpen, setIsOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [error, setError] = useState<string>()

  const confirm = (event: MouseEvent) => {
    // The dialog stays open until the server answers.
    event.preventDefault()
    if (isDeleting) return
    setIsDeleting(true)
    setError(undefined)
    void deleteVehicle(supabase, vehicleId).then((answer) => {
      if (answer.result === 'accepted') {
        const state: DeletedState = { vehicleDeleted: true }
        void navigate('/vehicules', { state })
        return
      }
      setIsDeleting(false)
      setIsOpen(false)
      setError(explainDeletion(answer))
    })
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <AlertDialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!isDeleting) setIsOpen(next)
        }}
      >
        <AlertDialogTrigger asChild>
          <Button variant="destructive">Supprimer le véhicule</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer ce véhicule ?</AlertDialogTitle>
            <AlertDialogDescription>
              Les photos, l’annonce et les détails de ce véhicule seront supprimés définitivement.
              Vos crédits ne changent pas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Annuler</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={isDeleting} onClick={confirm}>
              {isDeleting ? 'Suppression…' : 'Supprimer'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
