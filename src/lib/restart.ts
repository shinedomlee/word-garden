/**
 * The browser or the iPad can reload the page in the middle of practice. Chris then lands on Today, with
 * his pomodoro still saved but waiting for a tap. These notes, kept in the tab's own memory (sessionStorage),
 * let the next start tell that it happened, take him back to practice, and say why.
 */
import { count } from './util'

/** The part of sessionStorage that is used. */
export interface Memory {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** How often practice says it is still on screen. */
export const BEAT_MS = 5000
/** Practice was interrupted if the page was alive in it this recently; later, it was just left. */
export const RESUME_WITHIN_MS = 2 * 60_000
/**
 * Going back is tried this many times in this long, then Chris is left on Today: if practice itself breaks
 * the page, it must not be sent back into it for ever. He can always tap Continue.
 */
export const MAX_RESUMES = 5
export const RESUME_HISTORY_MS = 10 * 60_000
const DETAIL_MAX = 160
const WEEK_MS = 7 * 24 * 3600_000

export type RestartCause = 'update' | 'error' | 'unknown'
export interface Restart { at: number; cause: RestartCause; detail?: string }

/** Present while practice is on screen: when the page last said so. */
interface Alive { at: number }
/** The last thing that could have reloaded the page. */
interface Note { at: number; cause: 'update' | 'error'; detail?: string }

const ALIVE = 'wg:alive'
const NOTE = 'wg:note'
const RESUMES = 'wg:resumes'

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isAlive = (v: unknown): v is Alive => isObject(v) && finite(v.at)
const isNote = (v: unknown): v is Note => isObject(v) && finite(v.at) && (v.cause === 'update' || v.cause === 'error')

const isTimes = (v: unknown): v is number[] => Array.isArray(v) && v.every(finite)

function read<T>(memory: Memory, key: string, valid: (v: unknown) => v is T): T | null {
  try {
    const v: unknown = JSON.parse(memory.getItem(key) ?? 'null')
    return valid(v) ? v : null
  } catch {
    return null
  }
}

/** value null: forget it. A browser that refuses to store anything (private mode) only loses this help. */
function write(memory: Memory, key: string, value: Alive | Note | number[] | null): void {
  try {
    if (value === null) memory.removeItem(key)
    else memory.setItem(key, JSON.stringify(value))
  } catch {
    /* nothing to do: the app works without these notes */
  }
}

const noMemory: Memory = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
export function browserMemory(): Memory {
  try {
    return globalThis.sessionStorage ?? noMemory
  } catch {
    return noMemory
  }
}

/** Practice is on screen (on) or has been left, finished or stopped (off). */
export function practiceBeat(memory: Memory, now: number, on: boolean): void {
  write(memory, ALIVE, on ? { at: now } : null)
}

/** The app is about to reload itself for a new version. */
export function noteReload(memory: Memory, now: number): void {
  write(memory, NOTE, { at: now, cause: 'update' })
}

/** Something threw and nothing caught it: the page may be about to go blank. */
export function noteError(memory: Memory, now: number, message: string): void {
  write(memory, NOTE, { at: now, cause: 'error', detail: String(message ?? '').slice(0, DETAIL_MAX) })
}

const recentResumes = (memory: Memory, now: number): number[] =>
  (read(memory, RESUMES, isTimes) ?? []).filter(t => now - t >= 0 && now - t < RESUME_HISTORY_MS)

/** The page was taken back into practice (after takeRestart said it may). */
export function noteResume(memory: Memory, now: number): void {
  write(memory, RESUMES, [...recentResumes(memory, now), now])
}

/**
 * Called once when the page starts. If it was reloaded while practice was on screen, says so (restart), and
 * whether it may go straight back to practice (mayResume: not too often, see MAX_RESUMES). The notes are used
 * up by this, so a start that never shows a card leaves nothing behind that could look like practice later.
 */
export function takeRestart(memory: Memory, now: number): { mayResume: boolean; restart: Restart | null } {
  const alive = read(memory, ALIVE, isAlive)
  const note = read(memory, NOTE, isNote)
  write(memory, ALIVE, null)
  write(memory, NOTE, null)
  const age = alive ? now - alive.at : -1
  if (!alive || age < 0 || age > RESUME_WITHIN_MS) return { mayResume: false, restart: null }
  const named = note && now - note.at >= 0 && now - note.at <= RESUME_WITHIN_MS
  const restart: Restart = named ? { at: alive.at, cause: note.cause, ...(note.detail !== undefined && { detail: note.detail }) } : { at: alive.at, cause: 'unknown' }
  return { mayResume: recentResumes(memory, now).length < MAX_RESUMES, restart }
}

/** What was stored, without anything damaged in it. */
export function cleanRestarts(v: unknown): Restart[] {
  if (!Array.isArray(v)) return []
  return v.filter((r): r is Restart => isObject(r) && finite(r.at) && ['update', 'error', 'unknown'].includes(r.cause as string))
}

const CAUSE: Record<RestartCause, (r: Restart) => string> = {
  update: () => 'a new version of the app took over',
  error: r => `the app hit an error${r.detail ? ` (${r.detail})` : ''}`,
  unknown: () => 'the browser or the iPad restarted the page',
}

/** For Settings: how often practice was reloaded in the last week, and the last cause; '' when it was not. */
export function restartText(list: Restart[], now: Date): string {
  const recent = list.filter(r => now.getTime() - r.at >= 0 && now.getTime() - r.at <= WEEK_MS).sort((a, b) => a.at - b.at)
  const last = recent.at(-1)
  if (!last) return ''
  const when = new Date(last.at).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' })
  return `The page restarted ${count(recent.length, 'time')} during practice in the last 7 days. The last time was ${when}: ${CAUSE[last.cause](last)}.`
}
