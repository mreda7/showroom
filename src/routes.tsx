import { Navigate, type RouteObject } from 'react-router'

import { AppShell } from '@/components/app-shell'
import { ErrorPage } from '@/pages/error'
import { NewVehiclePage } from '@/pages/new-vehicle'
import { NotFoundPage } from '@/pages/not-found'
import { VehiclesPage } from '@/pages/vehicles'

export const routes: RouteObject[] = [
  {
    // Catches the render error of any page.
    errorElement: <ErrorPage />,
    children: [
      { path: '/', element: <Navigate to="/vehicules/nouveau" replace /> },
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
