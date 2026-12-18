import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { needReload } from './appUpdate'
import { addMissingCards, canReturnToPractice, recordRestart } from './lib/db'
import { browserMemory, noteError, noteResume, takeRestart } from './lib/restart'
import { SyncProvider } from './sync'
import { ToastProvider } from './ui'
import './styles.css'

// A new version reloads the page, but not in the middle of practice.
registerSW({ immediate: true, onNeedReload: () => needReload() })
const memory = browserMemory()
// An error nothing caught may be what blanks the page: remember it for the restart's note.
window.addEventListener('error', e => noteError(memory, Date.now(), e.message))
// Words saved before Use it existed get its card (once; later runs find nothing to add).
void addMissingCards().catch(() => undefined)

/**
 * The page may have been reloaded in the middle of practice: say so, and go back to it if that can be done
 * without changing anything (a pomodoro whose time is up is saved on Today, with its message).
 */
async function start(): Promise<boolean> {
  const { mayResume, restart } = takeRestart(memory, Date.now())
  if (!restart) return false
  const resume = mayResume && (await canReturnToPractice().catch(() => false))
  if (resume) noteResume(memory, Date.now())
  console.warn(`practice: the page restarted (${restart.cause}); ${resume ? 'going back to practice' : 'staying on Today'}`)
  void recordRestart(restart).catch(() => undefined)
  return resume
}

void start().then(resume =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider>
        <SyncProvider>
          <App resume={resume} />
        </SyncProvider>
      </ToastProvider>
    </StrictMode>,
  ),
)
