import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { SyncProvider } from './sync'
import { ToastProvider } from './ui'
import './styles.css'

registerSW({ immediate: true })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <SyncProvider>
        <App />
      </SyncProvider>
    </ToastProvider>
  </StrictMode>,
)
