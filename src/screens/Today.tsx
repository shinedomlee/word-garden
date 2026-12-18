import { useLiveQuery } from 'dexie-react-hooks'
import { buildTodayPlan, db, getPomodoro, saveSettings } from '../lib/db'
import { unlockAudio } from '../lib/audio'
import { stageOf, STAGES } from '../lib/stats'
import { canResume, goalLeft, goalText, goalTimeText, minutesDone, tally, waitingText, workText } from '../lib/pomodoro'
import { DIRECTION_LABEL, type Settings } from '../lib/types'
import { allMetText, CHECKPOINT_LABEL, type Forecast } from '../lib/forecast'
import { dayKey } from '../lib/util'
import { Icon, useDoneToday, useNow, type Streak } from '../ui'
import { useForecast } from '../useForecast'
import type { Route } from '../App'

function greeting(d: Date) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

const isIpadSafari = () =>
  (/iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) &&
  !(navigator as Navigator & { standalone?: boolean }).standalone

export function Today({ settings, streak, inboxCount, onStart, onGo }: { settings: Settings; streak?: Streak; inboxCount: number; onStart: () => void; onGo: (r: Route) => void }) {
  const now = useNow()
  const doneToday = useDoneToday(now)
  const words = useLiveQuery(() => db.words.toArray(), [])
  const cards = useLiveQuery(() => db.cards.toArray(), [])
  const today = useLiveQuery(() => buildTodayPlan(), [words, cards, settings, dayKey(now)])
  const left = useLiveQuery(getPomodoro, [])
  /** A pomodoro the app was closed on, to go on with today. */
  const open = left && left.ops.length > 0 && canResume(left, now) ? left : null
  const forecast = useForecast(words, cards, settings, now, doneToday)

  if (!words || !cards || left === undefined || !today) return null
  const { goal } = today.plan
  const active = words.filter(w => w.status === 'active')
  const wordOf = new Map(words.map(w => [w.id, w.word]))
  const counts = [0, 1, 2, 3, 4].map(s => active.filter(w => stageOf(w, cards, settings) === s).length)
  const recentWords = words.slice().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 4)
  const toDo = goalLeft(goal) > 0

  return (
    <section className="scr" aria-label="Today">
      <div>
        <p className="label">{now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <h1 className="h1">{greeting(now)}, {settings.learner}</h1>
      </div>

      {isIpadSafari() && !settings.installHintDismissed && (
        <div className="notice green">
          <span>Install Word Garden: tap the Share button, then <b>Add to Home Screen</b>. It opens full screen and keeps its data safer.</span>
          <button type="button" className="btn small" onClick={() => void saveSettings({ installHintDismissed: true })}>Got it</button>
        </div>
      )}

      {active.length === 0 ? (
        <div className="card empty">
          <Icon name="sprout" className="lg" />
          <p className="big">The garden is empty</p>
          <p className="sub">Add the first words Chris has met in books, lessons or conversation.</p>
          <button type="button" className="btn primary" onClick={() => onGo('add')}>Add words</button>
        </div>
      ) : open ? (
        <div className="card hero-card">
          <div>
            <p className="label">Not finished yet</p>
            <p className="big">{minutesDone(open)} of {open.minutes} minutes done</p>
            <p className="sub">{workText(tally(open.ops))} so far. Finish this pomodoro today to save it.</p>
          </div>
          <button type="button" className="btn primary lg" onClick={() => { unlockAudio(); onStart() }}>
            Continue your pomodoro<Icon name="arrow" />
          </button>
        </div>
      ) : (
        <div className="card hero-card">
          <div>
            <p className="label">Today's goal</p>
            {toDo ? (
              <>
                <p className="big">{goalText(goal)}</p>
                <p className="sub">{goalTimeText(goal, settings.sessionMinutes)}{goal.done > 0 && !streak?.today && ' Finish the goal to count today in your streak.'}</p>
              </>
            ) : (
              <>
                <p className="big">All done for today</p>
                <p className="sub">{streak?.days ? `${streak.days}-day streak. ` : ''}New reviews appear tomorrow.</p>
              </>
            )}
            {goal.waiting > 0 && <p className="sub">{waitingText(goal)}</p>}
          </div>
          <button type="button" className="btn primary lg" disabled={!toDo} onClick={() => { unlockAudio(); onStart() }}>
            Start a {settings.sessionMinutes}-minute pomodoro<Icon name="arrow" />
          </button>
        </div>
      )}

      {inboxCount > 0 && (
        <div className="notice">
          <span><b>{inboxCount}</b> {inboxCount === 1 ? 'word is' : 'words are'} waiting in the Inbox for a meaning to be picked.</span>
          <button type="button" className="btn small" onClick={() => onGo('add')}>Open Inbox</button>
        </div>
      )}

      {active.length > 0 && (
        <div className="two">
          <div className="card">
            <p className="label"><Icon name="drop" className="sm sun-ic" />Needs water</p>
            {goal.due.length === 0 ? (
              <p className="sub">{goal.waiting > 0 ? 'Nothing else is due today.' : 'Nothing is due. Every word is watered.'}</p>
            ) : (
              <ul className="list">
                {goal.due.slice(0, 6).map(c => <li key={c.id}><b>{wordOf.get(c.wordId)}</b><span>{DIRECTION_LABEL[c.direction]}</span></li>)}
                {goal.due.length > 6 && <li><span>and {goal.due.length - 6} more</span></li>}
              </ul>
            )}
          </div>
          <div className="card">
            <p className="label">Recently added</p>
            <ul className="list">
              {recentWords.map(w => <li key={w.id}><b>{w.word}</b><span>{w.addedBy}{w.metIn ? ` · ${w.metIn}` : ''}</span></li>)}
            </ul>
          </div>
        </div>
      )}

      {active.length > 0 && (
        <div className="card">
          <div className="row-between"><p className="label">Garden</p><button type="button" className="btn quiet" onClick={() => onGo('garden')}>Open garden</button></div>
          <div className="seg" role="img" aria-label={`Garden by stage: ${counts.map((c, s) => `${STAGES[s]} ${c}`).join(', ')}`}>
            {counts.map((c, s) => (c ? <i key={s} className={`s${s}`} style={{ flex: c }} /> : null))}
          </div>
          <ul className="legend">
            {counts.map((c, s) => <li key={s}><i className={`sw s${s}`} style={s === 0 ? { background: 'var(--g0-line)', border: 0 } : undefined} />{STAGES[s]} <b>{c}</b></li>)}
          </ul>
          <MasteryForecast forecast={forecast} now={now} settings={settings} />
        </div>
      )}
    </section>
  )
}

/** Where the garden is heading if practice keeps going every day. */
function MasteryForecast({ forecast, now, settings }: { forecast: Forecast | null | undefined; now: Date; settings: Settings }) {
  if (forecast === null) return null
  return (
    <div className="forecast">
      <p className="label">Forecast: words Mastered after…</p>
      {forecast === undefined ? <p className="help">Working out the forecast…</p> : (
        <>
          <ul className="fc">
            {forecast.mastered.map(m => {
              const pct = `${Math.round(m.share * 100)}%`
              return <li key={m.day} aria-label={`${pct} of words Mastered after ${CHECKPOINT_LABEL[m.day]}`}><b>{pct}</b><span>{CHECKPOINT_LABEL[m.day]}</span></li>
            })}
          </ul>
          <p className="help">
            {allMetText(forecast, now, settings.newPerDay)} This assumes {settings.learner} finishes every day's goal and remembers as
            well as the schedule expects. It is a guide, not a promise: a slip can send a Mastered word back a stage or more.
          </p>
        </>
      )}
    </div>
  )
}
