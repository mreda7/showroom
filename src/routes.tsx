import { Outlet, type RouteObject } from 'react-router'

import { AppShell } from '@/components/app-shell'
import { GuestOnly } from '@/components/guest-only'
import { PublicLayout } from '@/components/public-layout'
import { SessionProvider } from '@/components/session-provider'
import { ConfirmationPage } from '@/pages/confirmation'
import { ErrorPage } from '@/pages/error'
import { HomePage } from '@/pages/home'
import { LoginPage } from '@/pages/login'
import { NewVehiclePage } from '@/pages/new-vehicle'
import { NotFoundPage } from '@/pages/not-found'
import { SignUpPage } from '@/pages/sign-up'
import { VehiclesPage } from '@/pages/vehicles'
import { VerifyEmailPage } from '@/pages/verify-email'

export const routes: RouteObject[] = [
  {
    // Catches the render error of any page.
    errorElement: <ErrorPage />,
    element: (
      <SessionProvider>
        <Outlet />
      </SessionProvider>
    ),
    children: [
      {
        element: <PublicLayout />,
        children: [
          { path: '/', element: <HomePage /> },
          {
            path: '/inscription',
            element: (
              <GuestOnly>
                <SignUpPage />
              </GuestOnly>
            ),
          },
          { path: '/verifier-email', element: <VerifyEmailPage /> },
          { path: '/confirmation', element: <ConfirmationPage /> },
          { path: '/connexion', element: <LoginPage /> },
        ],
      },
      {
        // Pages with the tabs. Pages outside this layout show none.
        element: <AppShell />,
        children: [
          { path: '/vehicules/nouveau', element: <NewVehiclePage /> },
          { path: '/vehicules', element: <VehiclesPage /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]
