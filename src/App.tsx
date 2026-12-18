import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { setPracticing } from './appUpdate'
import { buildTodayPlan, checkGoal, db, settlePomodoro } from './lib/db'
import { setVoiceLang } from './lib/audio'
import { goalLeft } from './lib/pomodoro'
import { browserMemory, practiceBeat } from './lib/restart'
import { dayKey } from './lib/util'
import { Icon, useNow, useSettings, useStreak, useToast } from './ui'
import { useSync } from './sync'
import { Today } from './screens/Today'
import { Session } from './screens/Session'
import { Garden } from './screens/Garden'
import { AddWords } from './screens/AddWords'
import { Progress } from './screens/Progress'
import { SettingsScreen } from './screens/Settings'

export type Route = 'today' | 'practice' | 'garden' | 'add' | 'progress' | 'settings'
const ROUTES: Route[] = ['today', 'practice', 'garden', 'add', 'progress', 'settings']

function routeFromHash(): Route {
  const h = window.location.hash.replace('#', '') as Route
  return ROUTES.includes(h) && h !== 'practice' ? h : 'today'
}

const NAV: { route: Route; label: string; icon: string }[] = [
  { route: 'today', label: 'Today', icon: 'home' },
  { route: 'garden', label: 'Garden', icon: 'sprout' },
  { route: 'add', label: 'Add', icon: 'plus' },
  { route: 'progress', label: 'Progress', icon: 'chart' },
  { route: 'settings', label: 'Settings', icon: 'sliders' },
]

/** Sync state in the top bar; opens Settings. Hidden when there is no Notion server. */
function NotionChip({ onOpen }: { onOpen: () => void }) {
  const { server, link, otherWorkspace, status } = useSync()
  if (server.kind !== 'signed_in' && server.kind !== 'signed_out') return null
  const [label, tone] =
    server.kind === 'signed_out' ? ['Connect Notion', '']
    : !link || otherWorkspace ? ['Choose a Notion database', 'sun']
    : status.state === 'running' ? ['Syncing…', 'green']
    : status.state === 'error' ? ['Sync problem', 'bad']
    : ['Synced', 'green']
  return (
    <button type="button" className={`chip notion-chip ${tone}`} onClick={onOpen} aria-label={`Notion: ${label}`} title={status.state === 'error' ? status.message : undefined}>
      <Icon name={status.state === 'running' ? 'sync' : 'cloud'} className={`sm${status.state === 'running' ? ' spin' : ''}`} />
      <span className="nc-label">{label}</span>
    </button>
  )
}

/** resume: the page was reloaded in the middle of practice, so it goes straight back to it. */
export function App({ resume = false }: { resume?: boolean }) {
  const [route, setRoute] = useState<Route>(() => (resume ? 'practice' : routeFromHash()))
  /** Starting another pomodoro opens practice afresh. */
  const [round, setRound] = useState(0)
  const toast = useToast()
  const settings = useSettings()
  const now = useNow()
  const streak = useStreak(now)
  const inboxCount = useLiveQuery(() => db.words.where('status').equals('inbox').count(), []) ?? 0

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (settings) setVoiceLang(settings.voice)
  }, [settings?.voice])

  // Ask the browser to keep this site's data; Safari otherwise may clear it after 7 days unused.
  useEffect(() => {
    void navigator.storage?.persist?.().catch(() => undefined)
  }, [])

  const go = (r: Route) => {
    setRoute(r)
    if (r !== 'practice') history.replaceState(null, '', `#${r}`)
  }

  // A new version of the app waits until practice is closed.
  useEffect(() => setPracticing(route === 'practice'), [route])
  // Any way out of practice (Leave, the last screen, the garden) ends the note that practice is on screen.
  useEffect(() => {
    if (route !== 'practice') practiceBeat(browserMemory(), Date.now(), false)
  }, [route])

  // A pomodoro the app was closed on: save it if its time was up, forget it if it is from another day.
  // Then today's goal: with nothing left to do, the day counts for the streak.
  const today = dayKey(now)
  /** However that came about: practice, a paused word, or a change from Notion. */
  const goalDone = useLiveQuery(() => buildTodayPlan().then(t => goalLeft(t.plan.goal) === 0, () => false), [today])
  useEffect(() => {
    if (route === 'practice') return
    void settlePomodoro()
      .then(r => {
        if (r === 'saved') toast('Your finished pomodoro is saved.')
        if (r === 'dropped') toast("An earlier pomodoro wasn't finished that day, so it wasn't saved.")
      })
      .catch(e => console.error('pomodoro: the one left open could not be settled', e))
      .then(() => checkGoal())
  }, [route, today, goalDone, toast])

  return (
    <div className={`shell${route === 'practice' ? ' focus' : ''}`}>
      <header className="topbar">
        <span className="logo"><Icon name="leaf" />Word Garden</span>
        <span className="spacer" />
        {!!streak?.days && <span className="chip sun"><Icon name="flame" className="sm" />{streak.days}-day streak</span>}
        <NotionChip onOpen={() => go('settings')} />
        <span className="avatar" role="img" aria-label={settings?.learner ?? 'Learner'}>{(settings?.learner ?? 'C').slice(0, 1).toUpperCase()}</span>
      </header>
      <nav className="rail" aria-label="Sections">
        {NAV.map(n => (
          <button key={n.route} type="button" className={route === n.route ? 'on' : ''} aria-current={route === n.route ? 'page' : undefined} onClick={() => go(n.route)}>
            <Icon name={n.icon} />
            {n.label}
            {n.route === 'add' && inboxCount > 0 && <span className="badge" aria-label={`${inboxCount} in Inbox`}>{inboxCount}</span>}
          </button>
        ))}
      </nav>
      <main className="main">
        {!settings ? null : route === 'practice' ? (
          <Session key={round} settings={settings} onExit={() => go('today')} onGarden={() => go('garden')} onAnother={() => setRound(r => r + 1)} />
        ) : route === 'garden' ? (
          <Garden settings={settings} />
        ) : route === 'add' ? (
          <AddWords settings={settings} />
        ) : route === 'progress' ? (
          <Progress settings={settings} />
        ) : route === 'settings' ? (
          <SettingsScreen settings={settings} />
        ) : (
          <Today settings={settings} streak={streak} inboxCount={inboxCount} onStart={() => go('practice')} onGo={go} />
        )}
      </main>
    </div>
  )
}
