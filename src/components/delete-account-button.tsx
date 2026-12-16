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
import { logOut } from '@/lib/account'
import { deleteAccount, explainAccountDeletion, REAUTHENTICATE } from '@/lib/account-deletion'
import { useUserId } from '@/lib/session'
import { supabase } from '@/lib/supabase'

/** What the welcome page reads after a deletion: it signs out, then says so. */
export interface AccountDeletedState {
  accountDeleted: true
}

/**
 * "Supprimer mon compte", then a confirmation. Once deleted, this device signs out and the welcome page
 * says so. A sign-in too old keeps the dialog open and offers to sign in again; any other refusal
 * closes it and the page says why. While deleting, the dialog cannot close.
 */
export function DeleteAccountButton() {
  const navigate = useNavigate()
  const userId = useUserId() ?? ''
  const [isOpen, setIsOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [mustSignIn, setMustSignIn] = useState(false)
  const [error, setError] = useState<string>()

  const confirm = (event: MouseEvent) => {
    // The dialog stays open until the server answers.
    event.preventDefault()
    if (isDeleting) return
    setIsDeleting(true)
    setError(undefined)
    void deleteAccount(supabase, userId).then((answer) => {
      if (answer.result === 'accepted') {
        // The welcome page signs this device out once it shows: from this page, the end of the
        // session would open the login page.
        const state: AccountDeletedState = { accountDeleted: true }
        void navigate('/', { state })
        return
      }
      setIsDeleting(false)
      if (answer.result === 'reauthenticate') {
        setMustSignIn(true)
        return
      }
      setIsOpen(false)
      setError(explainAccountDeletion(answer))
    })
  }

  const signInAgain = () => {
    setIsDeleting(true)
    void logOut(supabase).then(() => navigate('/connexion'))
  }

  return (
    <div className="mt-4 space-y-3">
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <AlertDialog
        open={isOpen}
        onOpenChange={(next) => {
          if (isDeleting) return
          setIsOpen(next)
          if (!next) setMustSignIn(false)
        }}
      >
        <AlertDialogTrigger asChild>
          <Button variant="destructive">Supprimer mon compte</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer votre compte ?</AlertDialogTitle>
            <AlertDialogDescription>
              Votre profil, votre logo, vos véhicules et toutes leurs photos seront supprimés
              définitivement. Vos crédits restants seront perdus. Les écritures de crédits sont
              conservées sans lien avec vous, comme la loi l&apos;exige.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {mustSignIn && (
            <p role="alert" className="text-destructive">
              {REAUTHENTICATE}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Annuler</AlertDialogCancel>
            {mustSignIn ? (
              <AlertDialogAction disabled={isDeleting} onClick={signInAgain}>
                Se reconnecter
              </AlertDialogAction>
            ) : (
              <AlertDialogAction variant="destructive" disabled={isDeleting} onClick={confirm}>
                {isDeleting ? 'Suppression…' : 'Supprimer définitivement'}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
