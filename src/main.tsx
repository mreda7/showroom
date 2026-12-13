import '@/start-monitoring'
import '@/index.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from '@/App'
import { reportError } from '@/lib/monitoring'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element in index.html')

createRoot(root, { onUncaughtError: reportError }).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
