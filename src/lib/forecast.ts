/**
 * The mastery forecast: the coming year played forward many times with the app's own planner and
 * scheduler, starting from the garden as it is now, and the middle outcome reported. It assumes
 * Chris practices every day, finishes the day's goal, and remembers each card as often as the scheduler
 * predicts. Pure: no storage and no clock; the randomness is seeded, so the same garden gives the
 * same forecast.
 */
import { applyReview, getScheduler, recallChance, type Scheduler } from './fsrs'
import { dayGoal, firstCheckDirection, meetingDue } from './session'
import { stageOf } from './stats'
import type { CardRec, Settings, Word } from './types'
import { addDays, cardIdFor, dayKey, startOfDay, whenText } from './util'

/** How far ahead the forecast looks. */
export const FORECAST_DAYS = 365
/** Days from today at which the Mastered share is reported: about 1, 3, 6 and 12 months. */
export const FORECAST_CHECKPOINTS = [30, 91, 182, 365] as const
export const CHECKPOINT_LABEL: Record<(typeof FORECAST_CHECKPOINTS)[number], string> = { 30: '1 month', 91: '3 months', 182: '6 months', 365: '1 year' }
/** Chance of a right answer the first time a card is asked; the scheduler has nothing to predict from yet. */
export const FIRST_ANSWER_RIGHT = 0.85
/** Enough plays for a steady middle outcome, few enough to finish in a few seconds on an iPad; odd, so there is one middle. */
export const FORECAST_RUNS = 11

export interface ForecastInput {
  now: Date
  /** The active words and their cards. */
  words: Word[]
  cards: CardRec[]
  settings: Settings
  /** Words with a graded answer today, and how many words were met today. */
  reviewedToday: string[]
  introducedToday: number
}

export interface Forecast {
  /** Days from today until every word has been met: 0 when it is by the end of today, null when not within a year. */
  allMet: number | null
  /** Words not met yet. */
  unmet: number
  /** Share of the words Mastered at each checkpoint. */
  mastered: { day: (typeof FORECAST_CHECKPOINTS)[number]; share: number }[]
  /** For each word not Mastered now: days until it is first Mastered, null when not within a year. */
  wordDays: Record<string, number | null>
}

export interface ForecastOptions { runs?: number; random?: () => number }

/** What the forecast starts from, out of what the screens already load. */
export function forecastInput(words: Word[], cards: CardRec[], settings: Settings, now: Date, doneToday: Set<string>): ForecastInput {
  const active = words.filter(w => w.status === 'active')
  const ids = new Set(active.map(w => w.id))
  const today = startOfDay(now)
  return {
    now,
    words: active,
    cards: cards.filter(c => ids.has(c.wordId)),
    settings,
    reviewedToday: [...doneToday].filter(id => ids.has(id)),
    // Counted like the real plan does: a word met today and then paused still used up a place.
    introducedToday: words.filter(w => w.introducedAt && w.introducedAt >= today).length,
  }
}

/** Changes when the forecast would: another day, other settings, or any change to a word or card. Not as the clock moves. */
export function forecastKey(x: ForecastInput): string {
  const { newPerDay, reviewLimit, targetRecall, directions } = x.settings
  // Whole seconds, so the sums do not depend on the order the cards come in.
  let due = 0, reps = 0, met = 0
  for (const c of x.cards) { due += Math.floor(c.dueAt.getTime() / 1000); reps += c.reps }
  for (const w of x.words) if (w.introducedAt) met++
  const ids = x.words.map(w => w.id).sort().join(',')
  return [dayKey(x.now), newPerDay, reviewLimit, targetRecall, JSON.stringify(directions), ids, met, x.cards.length, due, reps, x.reviewedToday.length, x.introducedToday].join('|')
}

/** The forecast for a garden, or null when it has no active words. */
export function forecastGarden(input: ForecastInput, s: Scheduler, opts: ForecastOptions = {}): Forecast | null {
  if (!input.words.some(w => w.status === 'active')) return null
  const random = opts.random ?? seeded(1)
  const runs = Array.from({ length: opts.runs ?? FORECAST_RUNS }, () => playYear(input, s, random))
  const days = (v: number) => (Number.isFinite(v) ? v : null)
  const wordDays: Record<string, number | null> = {}
  for (const id of runs[0].firstMastered.keys()) wordDays[id] = days(median(runs.map(r => r.firstMastered.get(id)!)))
  return {
    allMet: days(median(runs.map(r => r.allMet))),
    unmet: input.words.filter(w => w.status === 'active' && !w.introducedAt).length,
    mastered: FORECAST_CHECKPOINTS.map((day, i) => ({ day, share: median(runs.map(r => r.shares[i])) })),
    wordDays,
  }
}

/** What the worker answers: the forecast, or null if anything goes wrong, so the page never waits for ever. */
export async function forecastOrNull(input: ForecastInput, opts?: ForecastOptions): Promise<Forecast | null> {
  try {
    return forecastGarden(input, await getScheduler(input.settings.targetRecall), opts)
  } catch {
    return null
  }
}

/** When every word will have been met, in words: "Every word met by Dec 27." */
export function allMetText({ allMet, unmet }: Pick<Forecast, 'allMet' | 'unmet'>, now: Date, newPerDay: number): string {
  if (unmet === 0) return 'Every word has been met.'
  if (allMet === 0) return "Every word is met in today's practice."
  if (allMet === null) return newPerDay === 0 ? 'New words are set to 0 a day, so some words wait to be met.' : 'Not every word is met within a year at this pace.'
  const day = addDays(now, allMet)
  return `Every word met by ${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(day.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}.`
}

/** "Likely Mastered in about 4 months" for the Garden; empty while there is no forecast. */
export function masteredWhenText(days: number | null | undefined, now: Date): string {
  if (days === undefined) return ''
  if (days === null) return 'Likely Mastered: more than a year away'
  if (days === 0) return "Likely Mastered in today's practice"
  return `Likely Mastered ${whenText(addDays(now, days), now)}`
}

interface Run {
  allMet: number
  shares: number[]
  /** Day each word not Mastered at the start is first Mastered; Infinity when it is not within the year. */
  firstMastered: Map<string, number>
}

/** One play of the year: each day the whole goal is done, a card answered right with the chance the scheduler predicts. */
function playYear(input: ForecastInput, s: Scheduler, random: () => number): Run {
  const { settings } = input
  const words = input.words.filter(w => w.status === 'active').map(w => ({ ...w }))
  const byWord = new Map(words.map(w => [w.id, w]))
  const cards = input.cards.filter(c => byWord.has(c.wordId)).map(c => ({ ...c }))
  const at = new Map(cards.map((c, i) => [c.id, i]))
  const own = new Map<string, number[]>(words.map(w => [w.id, []]))
  cards.forEach((c, i) => own.get(c.wordId)!.push(i))
  const isMastered = (w: Word) => stageOf(w, own.get(w.id)!.map(i => cards[i]), settings) === 4

  const checkDir = firstCheckDirection(settings)
  const mastered = new Set(words.filter(isMastered).map(w => w.id))
  const firstMastered = new Map(words.filter(w => !mastered.has(w.id)).map(w => [w.id, Infinity]))
  let unmet = words.filter(w => !w.introducedAt).length
  let allMet = unmet === 0 ? 0 : Infinity
  const shares: number[] = []

  for (let day = 0; day <= FORECAST_DAYS; day++) {
    // Calendar days, so a change to or from daylight saving time does not skip or repeat one.
    const now = addDays(input.now, day)
    const { due, fresh } = dayGoal({
      now, words, cards, settings,
      reviewedToday: new Set(day === 0 ? input.reviewedToday : []),
      introducedToday: day === 0 ? input.introducedToday : 0,
      recall: c => recallChance(s, c.fsrs, now),
    })
    const touched = new Set<string>()
    const answer = (cardId: string) => {
      const i = at.get(cardId)
      if (i === undefined) return
      const c = cards[i]
      const p = c.reps === 0 ? FIRST_ANSWER_RIGHT : recallChance(s, c.fsrs, now)
      cards[i] = applyReview(s, c, random() < p ? 3 : 1, now)
      touched.add(c.wordId)
    }
    for (const c of due) answer(c.id)
    for (const { id } of fresh) {
      byWord.get(id)!.introducedAt = now
      for (const i of own.get(id)!) cards[i] = { ...cards[i], dueAt: meetingDue(cards[i].direction, checkDir, now) }
      unmet--
      if (checkDir) answer(cardIdFor(id, checkDir))
    }
    // A word's stage changes only when one of its cards is answered.
    for (const id of touched) {
      if (!isMastered(byWord.get(id)!)) { mastered.delete(id); continue }
      mastered.add(id)
      if (firstMastered.get(id) === Infinity) firstMastered.set(id, day)
    }
    if (unmet === 0 && allMet === Infinity) allMet = day
    if ((FORECAST_CHECKPOINTS as readonly number[]).includes(day)) shares.push(mastered.size / words.length)
  }
  return { allMet, shares, firstMastered }
}

/** The middle value (the lower one of the two middles for an even count). */
function median(xs: number[]): number {
  const v = xs.slice().sort((a, b) => a - b)
  return v[Math.floor((v.length - 1) / 2)]
}

/** A small seeded random generator (mulberry32), so a forecast does not change between visits. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
