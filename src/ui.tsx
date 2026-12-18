import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getGoalDays, mergeSettings } from './lib/db'
import { meaningsOf } from './lib/meanings'
import { countedDays, doneTodaySet, STAGES, streak, type Stage } from './lib/stats'
import { addDays, dayKey, startOfDay } from './lib/util'
import { formChain, linkText } from './lib/irregular'
import { speechStatus } from './lib/audio'
import type { ServerState } from './lib/notion'
import type { SpeechStatus } from './lib/shared'
import { defaultKey, isPhrase, phraseWords } from './lib/phrases'
import type { Direction, FormLink, Grade, Settings, Word } from './lib/types'

/* ---------- icons ---------- */

const PATHS: Record<string, ReactNode> = {
  home: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />,
  sprout: (<><path d="M12 21v-9" /><path d="M12 12c0-4 3-7 8-7 0 5-3 7-8 7z" /><path d="M12 14c0-3-2.5-5-7-5 0 3.5 2.5 5 7 5z" /></>),
  plus: <path d="M12 5v14M5 12h14" />,
  chart: <path d="M5 20v-6M11 20V8M17 20V11M3 20h18" />,
  sliders: (<><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></>),
  ear: (<><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4" height="7" rx="1.5" /><rect x="17" y="14" width="4" height="7" rx="1.5" /></>),
  eye: (<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  bulb: (<><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z" /></>),
  speaker: (<><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /></>),
  flame: <path d="M12 22c4 0 7-2.7 7-6.8 0-3.2-2-5.7-4-7.7-.4 2-1.4 3.3-2.8 3.8.4-3.3-1-6.4-3.7-8.3.2 3.3-1.8 5.6-3.3 7.6C4.3 12 5 13.6 5 15.2 5 19.3 8 22 12 22z" />,
  drop: <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  leaf: (<><path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15" /><path d="M5 19c3-4 6-6.5 10-8.5" /></>),
  play: <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />,
  cloud: <path d="M7 18h10.5a4 4 0 0 0 .4-7.98A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 7 18z" />,
  sync: (<><path d="M20 11a8 8 0 0 0-14.4-4.6L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.4 4.6L20 16" /><path d="M20 20v-4h-4" /></>),
  inbox: (<><path d="M4 13l2.5-8h11L20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /><path d="M4 13h5l1 2h4l1-2h5" /></>),
  lock: (<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  pencil: (<><path d="M4 20l1-4L16 5l3 3L8 19z" /><path d="M14 7l3 3" /></>),
}

/** The icon for each direction, in practice and on Progress. */
export const DIRECTION_ICON: Record<Direction, string> = { hear: 'ear', see: 'eye', recall: 'bulb', use: 'pencil' }

export function Icon({ name, className = '' }: { name: keyof typeof PATHS | string; className?: string }) {
  return (
    <svg className={`ic ${className}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  )
}

/* ---------- practice fields ---------- */

/** Chris answers without the keyboard's help: no auto-correct, suggestions, spell check or auto-capitals,
    while typing and after. Spread it on every field Chris answers in. These are requests to the browser:
    the iPad may still show its suggestion bar (README, "Turn off typing help on the iPad"). */
export const NO_TYPING_HELP = { autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false, writingsuggestions: 'false' } as const

/* ---------- toast ---------- */

const ToastCtx = createContext<(msg: string) => void>(() => undefined)
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const show = useCallback((m: string) => {
    setMsg(m)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setMsg(''), 3600)
  }, [])
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toast" role="status" hidden={!msg}>{msg}</div>
    </ToastCtx.Provider>
  )
}

/* ---------- data hooks ---------- */

export function useSettings(): Settings | undefined {
  return useLiveQuery(async () => mergeSettings((await db.kv.get('settings'))?.value), [])
}

/**
 * Current time, refreshed every minute so "due today" views stay honest, and at once when the app is opened
 * again: its timers stop while the iPad sleeps.
 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const tick = () => setNow(new Date())
    const back = () => { if (document.visibilityState === 'visible') tick() }
    const t = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', back)
    }
  }, [])
  return now
}

/** Words already practiced today; they wait until tomorrow even if a card is due. Undefined while loading. */
export function useDoneToday(now: Date): Set<string> | undefined {
  const day = startOfDay(now).getTime()
  const today = useLiveQuery(() => db.reviews.where('at').aboveOrEqual(new Date(day)).toArray(), [day])
  return today ? doneTodaySet(today, now) : undefined
}

export interface Streak {
  days: number
  /** Whether today counts already. */
  today: boolean
}
/** The streak: days in a row whose goal was done. Undefined while loading. */
export function useStreak(now: Date): Streak | undefined {
  const reviews = useLiveQuery(() => db.reviews.where('at').aboveOrEqual(addDays(new Date(), -400)).toArray(), [])
  const goals = useLiveQuery(getGoalDays, [])
  if (!reviews || goals === undefined) return undefined
  const counted = countedDays(reviews, goals)
  return { days: streak(counted, now), today: counted.has(dayKey(now)) }
}

/**
 * Whether the natural voice is on for this device's Notion account. Asked once the sign-in state is known,
 * and again when it changes. Undefined while asking, null when the server cannot be reached.
 */
export function useSpeechStatus(server: ServerState['kind']): SpeechStatus | null | undefined {
  const [status, setStatus] = useState<SpeechStatus | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    setStatus(undefined)
    if (server !== 'loading') void speechStatus().then(s => { if (live) setStatus(s) })
    return () => { live = false }
  }, [server])
  return status
}

/* ---------- small pieces ---------- */

/** "Past tense of “go” · go · went · gone": how an irregular form links to its base word. */
export function FormLinkLine({ link }: { link: FormLink }) {
  const text = linkText(link)
  return (
    <p className="form-link">
      <span>{text.charAt(0).toUpperCase() + text.slice(1)}</span>
      <span className="chain-sm">{formChain(link.base)}</span>
    </p>
  )
}

/** A word's meanings: one plain line, or a numbered list when it has several. Irregular forms also show their base word. */
export function MeaningList({ word, big = false, speakExample, showLink = true }: { word: Pick<Word, 'pos' | 'definition' | 'originalDefinition' | 'meanings'> & Partial<Pick<Word, 'formOf'>>; big?: boolean; speakExample?: (s: string) => void; showLink?: boolean }) {
  const ms = meaningsOf(word)
  const link = showLink && word.formOf ? <FormLinkLine link={word.formOf} /> : null
  if (ms.length === 1) {
    return (
      <>
        {link}
        <p className={big ? 'def' : undefined}>{ms[0].definition}</p>
        {speakExample && ms[0].example && <ExampleLine text={ms[0].example} onPlay={speakExample} />}
      </>
    )
  }
  return (
    <>
    {link}
    <ol className="meanings">
      {ms.map((m, i) => (
        <li key={i}>
          <span className="n">Meaning {i + 1}{m.pos ? ` · ${m.pos}` : ''}</span>
          <span className={big ? 'def' : undefined}>{m.definition}</span>
          {speakExample && m.example && <ExampleLine text={m.example} onPlay={speakExample} />}
        </li>
      ))}
    </ol>
    </>
  )
}

function ExampleLine({ text, onPlay }: { text: string; onPlay: (s: string) => void }) {
  return (
    <span className="ex">
      <button type="button" className="icon-btn" onClick={() => onPlay(text)} aria-label="Play this sentence"><Icon name="speaker" className="sm" /></button>
      {text}
    </span>
  )
}

/** A word, or a phrase with its key word marked: look <mark>at</mark>. */
export function PhraseText({ word }: { word: Pick<Word, 'word'> & Partial<Pick<Word, 'keyWord'>> }) {
  if (!isPhrase(word.word)) return <>{word.word}</>
  const key = word.keyWord ?? defaultKey(word.word)
  return (
    <>
      {phraseWords(word.word).map((w, i) => (
        <Fragment key={i}>{i > 0 && ' '}{i === key ? <mark className="key">{w}</mark> : w}</Fragment>
      ))}
    </>
  )
}

export function Syllables({ word }: { word: Pick<Word, 'syllables' | 'stress' | 'word'> }) {
  if (isPhrase(word.word)) return null
  const parts = word.syllables.length ? word.syllables : [word.word]
  if (parts.length < 2) return <span className="syl">{parts[0]}</span>
  return (
    <span className="syl" aria-label={`Syllables: ${parts.join(' ')}, stress on ${parts[word.stress] ?? parts[0]}`}>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && '·'}
          {i === word.stress ? <b>{p}</b> : p}
        </span>
      ))}
    </span>
  )
}

export function StageChip({ stage }: { stage: Stage }) {
  return <span className={`chip s${stage}`}>{STAGES[stage]}</span>
}

export const GRADE_LABEL: Record<Grade, string> = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' }

/**
 * A question over the screen. Escape closes it like its "stay" button. The browser focuses the first field
 * or button; mark another one with data-focus when Enter must not press the first.
 */
export function Modal({ label, describedBy, onClose, children }: { label: string; describedBy?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    d.querySelector<HTMLElement>('[data-focus]')?.focus()
    return () => d.close()
  }, [])
  return <dialog ref={ref} className="modal" aria-label={label} aria-describedby={describedBy} onCancel={e => { e.preventDefault(); onClose() }}>{children}</dialog>
}

/** A button that asks for a second tap before doing something that cannot be undone. */
export function ConfirmButton({ label, confirmLabel, onConfirm, className = 'btn danger' }: { label: string; confirmLabel: string; onConfirm: () => void; className?: string }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button type="button" className={className} onClick={() => setAsking(true)}>{label}</button>
  return (
    <span className="row">
      <button type="button" className="btn danger" onClick={() => { setAsking(false); onConfirm() }}>{confirmLabel}</button>
      <button type="button" className="btn" onClick={() => setAsking(false)}>Cancel</button>
    </span>
  )
}
