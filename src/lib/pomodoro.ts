/**
 * A pomodoro: one block of practice of a fixed length. What Chris does in it is kept apart as a list of
 * operations and goes into the garden only when the block finishes, so leaving early needs no undo and
 * nothing else in the app (or Notion) ever sees unfinished work. Pure; db.ts stores and saves it.
 */
import { applyReview, type Scheduler } from './fsrs'
import { meetingDue, type DayGoal, type Step } from './session'
import type { CardRec, Direction, Grade, ReviewRec, Word } from './types'
import { count, dayKey } from './util'

export type PracticeOp =
  /** Chris met a new word. own: the sentence written on that card ('' for none). */
  | { kind: 'meet'; wordId: string; checkDir: Direction | null; own: string; at: Date }
  | { kind: 'answer'; review: ReviewRec }
  /** A good Use it sentence, kept with the word when it has none yet. */
  | { kind: 'sentence'; wordId: string; text: string }

export interface Pomodoro {
  id: string
  startedAt: Date
  /** Its length. Fixed at the start: changing Settings does not change a running one. */
  minutes: number
  /** Practice time so far (see activeFor). */
  activeMs: number
  ops: PracticeOp[]
}

/* ---------- clock ---------- */

const MINUTE = 60_000
/** After this long without a tap or key the clock stops: nobody is practicing. */
export const IDLE_MS = 2 * MINUTE
/** The most one tick can add. The page's timers stop while the iPad sleeps, and that gap is not practice. */
export const MAX_TICK_MS = 5000

/** Practice time to add for the time since the last tick. */
export function activeFor(t: { sinceMs: number; visible: boolean; idleMs: number }): number {
  if (!t.visible || t.idleMs >= IDLE_MS) return 0
  return Math.min(MAX_TICK_MS, Math.max(0, t.sinceMs))
}

type Clock = Pick<Pomodoro, 'minutes' | 'activeMs'>
/** Time is up: leaving now saves, and the block is never dropped. */
export const isEarned = (p: Clock) => p.activeMs >= p.minutes * MINUTE
export const minutesLeft = (p: Clock) => Math.max(0, p.minutes - p.activeMs / MINUTE)
export const minutesDone = (p: Clock) => Math.min(p.minutes, Math.floor(p.activeMs / MINUTE))
export const clockText = (p: Clock) => (isEarned(p) ? "Time's up" : `${Math.ceil(minutesLeft(p))} min left`)

/** An unfinished pomodoro can be continued on the day it started. */
export const canResume = (p: Pomodoro, now: Date) => isEarned(p) || dayKey(p.startedAt) === dayKey(now)
/** Still running: its time is not up and it is from today, so it can be continued. */
export const isOpen = (p: Pomodoro, now: Date) => !isEarned(p) && canResume(p, now)
/** Whether leaving now throws something away. */
export const losesWork = (p: Pomodoro) => p.ops.length > 0 && !isEarned(p)

/* ---------- what was done ---------- */

export interface Tally { answers: number; newWords: number }
/** Extra tries after a miss are not counted: they belong to the answer before them. */
export function tally(ops: PracticeOp[]): Tally {
  return {
    answers: ops.filter(o => o.kind === 'answer' && o.review.graded).length,
    newWords: ops.filter(o => o.kind === 'meet').length,
  }
}

/** "12 answers and 3 new words" */
export const workText = (t: Tally) =>
  [(t.answers > 0 || !t.newWords) && count(t.answers, 'answer'), t.newWords > 0 && count(t.newWords, 'new word')].filter(Boolean).join(' and ')

/* ---------- the day's goal ---------- */

export const goalLeft = (g: DayGoal) => g.due.length + g.fresh.length
/** About how many pomodoros the rest of the goal takes. The app works it out again after each one. */
export const pomodorosFor = (seconds: number, minutes: number) => Math.max(1, Math.ceil(seconds / (minutes * 60)))

/** "8 new words · 45 reviews" */
export const goalText = ({ due, fresh }: DayGoal) =>
  [fresh.length > 0 && count(fresh.length, 'new word'), due.length > 0 && count(due.length, 'review')].filter(Boolean).join(' · ')

const morePomodoros = (g: DayGoal, minutes: number) => `about ${count(pomodorosFor(g.seconds, minutes), 'more pomodoro')}`

/** How much the goal still asks, for the card on Today. */
export function goalTimeText(g: DayGoal, minutes: number): string {
  if (g.done > 0) return `${g.done} of ${g.done + goalLeft(g)} words done. A${morePomodoros(g, minutes).slice(1)}.`
  return `About ${count(Math.max(1, Math.round(g.seconds / 60)), 'minute')}: ${count(pomodorosFor(g.seconds, minutes), 'pomodoro')} of ${minutes} minutes.`
}

/** Sentences left out of the goal because the checker could not be reached; '' when there are none. */
export const waitingText = ({ waiting }: DayGoal) =>
  waiting > 0 ? `The sentence checker couldn't be reached, so ${count(waiting, 'sentence')} ${waiting === 1 ? 'waits' : 'wait'} for another day.` : ''

/** What the last screen says after a pomodoro. */
export const goalAfterText = (g: DayGoal, minutes: number) =>
  goalLeft(g) === 0
    ? "Today's goal is done."
    : `${count(goalLeft(g), 'more word')} to finish today's goal: ${morePomodoros(g, minutes)}. Go on now, or take a break and come back when you are ready.`

/* ---------- the last screen ---------- */

export interface SummaryItem { wordId: string; kind: 'meet' | Direction; grade?: Grade; correct?: boolean; dueAt?: Date }
/** The finished pomodoro's list for the last screen. cards: as saved, for when each word comes back. */
export function practiceSummary(ops: PracticeOp[], cards: CardRec[]): SummaryItem[] {
  const due = new Map(cards.map(c => [c.id, c.dueAt]))
  return ops.flatMap((o): SummaryItem[] => {
    if (o.kind === 'meet') return [{ wordId: o.wordId, kind: 'meet' }]
    if (o.kind === 'answer' && o.review.graded) {
      const { wordId, direction, grade, correct, cardId } = o.review
      return [{ wordId, kind: direction, grade, correct, dueAt: due.get(cardId) }]
    }
    return []
  })
}

/* ---------- applying it to the garden ---------- */

export interface Garden { words: Word[]; cards: CardRec[] }

export const wordIdOf = (o: PracticeOp) => (o.kind === 'answer' ? o.review.wordId : o.wordId)

/**
 * The garden after a pomodoro: used both to save it and to plan the rest of a running one. The garden
 * given is not changed. done: the operations that were applied; those on a word (or card) that no longer
 * exists are left out.
 * savedAt becomes the version of every changed word, so the change wins when Notion syncs.
 */
export function applyOps(garden: Garden, ops: PracticeOp[], s: Scheduler, savedAt: Date): Garden & { reviews: ReviewRec[]; done: PracticeOp[] } {
  const words = new Map(garden.words.map(w => [w.id, w]))
  const cards = new Map(garden.cards.map(c => [c.id, c]))
  const reviews: ReviewRec[] = []
  const done: PracticeOp[] = []
  const change = (w: Word, patch: Partial<Word>) => words.set(w.id, { ...w, ...patch, updatedAt: savedAt })

  for (const o of ops) {
    const word = words.get(wordIdOf(o))
    const card = o.kind === 'answer' ? cards.get(o.review.cardId) : undefined
    if (!word || (o.kind === 'answer' && !card)) continue
    done.push(o)
    switch (o.kind) {
      case 'meet':
        change(word, { introducedAt: word.introducedAt ?? o.at, mySentence: o.own || word.mySentence })
        if (word.introducedAt) break // met on another device meanwhile: its cards have their dates
        // Its first-check card is due now, the other directions from tomorrow.
        for (const c of cards.values()) if (c.wordId === word.id) cards.set(c.id, { ...c, dueAt: meetingDue(c.direction, o.checkDir, o.at) })
        break
      case 'sentence':
        if (!word.mySentence) change(word, { mySentence: o.text })
        break
      case 'answer':
        // Graded answers reschedule the card with FSRS; extra tries are only kept in the history.
        if (o.review.graded) {
          cards.set(card!.id, applyReview(s, card!, o.review.grade, o.review.at))
          change(word, {})
        }
        reviews.push(o.review)
    }
  }
  return { words: [...words.values()], cards: [...cards.values()], reviews, done }
}

/** The plan for the rest of a pomodoro: a word met in it, and not answered yet, is still to have its first check. */
export function markChecks(steps: Step[], ops: PracticeOp[]): Step[] {
  const met = new Set(ops.filter(o => o.kind === 'meet').map(wordIdOf))
  return steps.map(s => (s.kind === 'review' && met.has(s.wordId) ? { ...s, check: true } : s))
}
