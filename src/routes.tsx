import type { RouteObject } from 'react-router'

import { AppShell } from '@/components/app-shell'
import { GuestOnly } from '@/components/guest-only'
import { PublicLayout } from '@/components/public-layout'
import { SessionGate } from '@/components/session-gate'
import { SessionProvider } from '@/components/session-provider'
import { PUBLIC } from '@/lib/session'
import { ConfirmationPage } from '@/pages/confirmation'
import { DemoPage } from '@/pages/demo'
import { ErrorPage } from '@/pages/error'
import { ForgotPasswordPage } from '@/pages/forgot-password'
import { GarageNamePage } from '@/pages/garage-name'
import { HomePage } from '@/pages/home'
import { LegalNoticePage, PrivacyPage, SalesPage, TermsPage } from '@/pages/legal'
import { LoginPage } from '@/pages/login'
import { NewPasswordPage } from '@/pages/new-password'
import { NewVehiclePage } from '@/pages/new-vehicle'
import { NotFoundPage } from '@/pages/not-found'
import { OffersPage } from '@/pages/offers'
import { PaymentPage } from '@/pages/payment'
import { SignUpPage } from '@/pages/sign-up'
import { VehicleResultPage } from '@/pages/vehicle-result'
import { VehiclesPage } from '@/pages/vehicles'
import { VerifyEmailPage } from '@/pages/verify-email'

export const routes: RouteObject[] = [
  {
    // Catches the render error of any page.
    errorElement: <ErrorPage />,
    element: (
      <SessionProvider>
        <SessionGate />
      </SessionProvider>
    ),
    children: [
      {
        element: <PublicLayout />,
        children: [
          { path: '/', handle: PUBLIC, element: <HomePage /> },
          {
            path: '/inscription',
            handle: PUBLIC,
            element: (
              <GuestOnly>
                <SignUpPage />
              </GuestOnly>
            ),
          },
          {
            path: '/essai',
            handle: PUBLIC,
            element: (
              <GuestOnly>
                <DemoPage />
              </GuestOnly>
            ),
          },
          { path: '/verifier-email', handle: PUBLIC, element: <VerifyEmailPage /> },
          { path: '/confirmation', handle: PUBLIC, element: <ConfirmationPage /> },
          {
            path: '/connexion',
            handle: PUBLIC,
            element: (
              <GuestOnly>
                <LoginPage />
              </GuestOnly>
            ),
          },
          {
            path: '/mot-de-passe-oublie',
            handle: PUBLIC,
            element: (
              <GuestOnly>
                <ForgotPasswordPage />
              </GuestOnly>
            ),
          },
          { path: '/nouveau-mot-de-passe', handle: PUBLIC, element: <NewPasswordPage /> },
          { path: '/conditions', handle: PUBLIC, element: <TermsPage /> },
          { path: '/confidentialite', handle: PUBLIC, element: <PrivacyPage /> },
          { path: '/mentions-legales', handle: PUBLIC, element: <LegalNoticePage /> },
          { path: '/conditions-de-vente', handle: PUBLIC, element: <SalesPage /> },
          { path: '/nom-du-garage', element: <GarageNamePage /> },
        ],
      },
      {
        // Pages with the tabs. Pages outside this layout show none.
        element: <AppShell />,
        children: [
          { path: '/vehicules/nouveau', element: <NewVehiclePage /> },
          { path: '/vehicules/:id', element: <VehicleResultPage /> },
          { path: '/vehicules', element: <VehiclesPage /> },
          { path: '/offres', element: <OffersPage /> },
          { path: '/paiement', element: <PaymentPage /> },
        ],
      },
      { path: '*', handle: PUBLIC, element: <NotFoundPage /> },
    ],
  },
]
