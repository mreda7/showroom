import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'

import { reportError, traceRoutes } from '@/lib/monitoring'
import { routes } from '@/routes'

const router = createBrowserRouter(routes)
traceRoutes(router)

export default function App() {
  return <RouterProvider router={router} onError={reportError} />
}
