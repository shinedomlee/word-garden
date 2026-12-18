import type { CardRec, Direction, Settings, Word } from './types'
import { addDays, endOfDay, startOfDay } from './util'

export type Step =
  | { kind: 'meet'; wordId: string }
  | { kind: 'review'; wordId: string; cardId: string; direction: Direction; check?: boolean }
  /** meaning: which of the word's meanings was missed, so the retry asks about that one again. */
  | { kind: 'retry'; wordId: string; cardId: string; direction: Direction; attempt: number; meaning?: number }

export interface PlanInput {
  now: Date
  words: Word[]
  cards: CardRec[]
  /** Words that already had a graded answer today: one direction per word per day. */
  reviewedToday: Set<string>
  introducedToday: number
  settings: Settings
  /** The sentence checker cannot answer: Use-it cards wait for another day. */
  sentencesWait?: boolean
  /** Predicted recall for a card right now (0 for never-reviewed cards). */
  recall: (c: CardRec) => number
}

/** What is left of a day's work, however many pomodoros it takes. */
export interface DayGoal {
  /** The card to ask for each word waiting for a review, most forgotten first. */
  due: CardRec[]
  /** Words to meet today, oldest first. */
  fresh: Word[]
  /** Words asked today already. */
  done: number
  /** Words due only for a sentence the checker cannot look at today: not part of the goal. */
  waiting: number
  /** About how long the rest takes. */
  seconds: number
}

/** One pomodoro of practice: as much of the day's goal as fits its time. */
export interface Plan {
  steps: Step[]
  goal: DayGoal
}

/** About how long each kind of step takes. Writing a sentence and reading the feedback takes longest. */
export const SECONDS = { review: 20, meet: 45, check: 15, use: 60 }
const costOf = (c: CardRec) => (c.direction === 'use' ? SECONDS.use : SECONDS.review)
/** A new word is met and then checked once the same day. */
const NEW_WORD_SECONDS = SECONDS.meet + SECONDS.check

/** A Use-it card Chris has never been asked: the first sentence for a word. */
const isFirstSentence = (c: CardRec) => c.direction === 'use' && c.reps === 0

/** First sentences a day for words met before Use it was turned on. */
export const FIRST_SENTENCES_PER_DAY = 3

/** Tries after a wrong answer that do not change the schedule. A sentence gets one: each check costs a little. */
export const retryLimit = (d: Direction) => (d === 'use' ? 1 : 3)

/** The direction used for a new word's first check. */
export function firstCheckDirection(s: Settings): Direction | null {
  return (['see', 'recall', 'hear'] as Direction[]).find(d => s.directions[d]) ?? null
}

/** When a card is due once Chris meets its word: the first-check card now, the other directions from tomorrow. */
export function meetingDue(direction: Direction, checkDir: Direction | null, now: Date): Date {
  return direction === checkDir ? now : startOfDay(addDays(now, 1))
}

/**
 * New dates for the first sentences of words met before Use it was turned on (their Use-it cards, never
 * asked, are due on a past day): a few a day from today, the words met longest ago first, so turning it
 * on for a garden of known words does not fill practice with sentences. Words met later keep the day
 * after meeting. Returns only the cards that move.
 */
export function spreadFirstSentences(words: Word[], cards: CardRec[], now: Date, perDay = FIRST_SENTENCES_PER_DAY): CardRec[] {
  const metAt = new Map(words.filter(w => w.status === 'active' && w.introducedAt).map(w => [w.id, w.introducedAt!.getTime()]))
  const today = startOfDay(now)
  return cards
    .filter(c => isFirstSentence(c) && metAt.has(c.wordId) && c.dueAt < today)
    .sort((a, b) => metAt.get(a.wordId)! - metAt.get(b.wordId)!)
    .map((c, i) => ({ ...c, dueAt: startOfDay(addDays(now, Math.floor(i / perDay))) }))
}

/**
 * Spreads the Use-it cards evenly among the other reviews, so sentences (the longest cards) are not bunched.
 * Each group keeps its order. A sentence is never first unless there is nothing else, and with at least as
 * many other cards as sentences, no two sentences sit side by side.
 */
export function spreadUseCards(reviews: CardRec[]): CardRec[] {
  const uses = reviews.filter(c => c.direction === 'use')
  const others = reviews.filter(c => c.direction !== 'use')
  if (!uses.length || !others.length) return [...reviews] // always a copy: the planner takes cards off it
  // How many of the others come before each sentence: evenly spaced, each centred in its share.
  const before = uses.map((_, j) => Math.max(1, Math.round(((j + 0.5) * others.length) / uses.length)))
  const out: CardRec[] = []
  let next = 0
  for (let i = 0; i < others.length; i++) {
    while (next < uses.length && before[next] === i) out.push(uses[next++])
    out.push(others[i])
  }
  return out.concat(uses.slice(next))
}

/**
 * The day's goal: every review due and the new words of the day. It does not depend on the time, and it
 * stays the same size while Chris works through it: a word only moves from "to do" to "done".
 */
export function dayGoal(input: PlanInput): DayGoal {
  const { now, words, cards, reviewedToday, introducedToday, settings, recall } = input
  const active = new Map(words.filter(w => w.status === 'active').map(w => [w.id, w]))
  const until = endOfDay(now)

  // Due cards of words Chris has already met, one card per word.
  const dueNow = (c: CardRec) => {
    const w = active.get(c.wordId)
    return !!w?.introducedAt && settings.directions[c.direction] && c.dueAt <= until && !reviewedToday.has(c.wordId)
  }
  const metAt = (c: CardRec) => active.get(c.wordId)!.introducedAt!.getTime()
  // A card never asked has no memory yet (recall 0), which would put it ahead of everything Chris is really
  // forgetting. A first sentence is not forgotten, only due: it counts as on time, so it comes after cards
  // that are slipping, and is a word's last choice among the directions due.
  const standing = (c: CardRec) => (isFirstSentence(c) ? settings.targetRecall : recall(c))
  const best = new Map<string, { card: CardRec; r: number }>()
  const dueWords = new Set<string>()
  for (const c of cards) {
    if (!dueNow(c)) continue
    dueWords.add(c.wordId)
    if (input.sentencesWait && c.direction === 'use') continue
    const r = standing(c)
    const cur = best.get(c.wordId)
    if (!cur || r < cur.r || (r === cur.r && cur.card.direction === 'use')) best.set(c.wordId, { card: c, r })
  }
  const due = Array.from(best.values()).sort((a, b) => a.r - b.r || metAt(a.card) - metAt(b.card)).map(x => x.card)

  // New words, unless the day has too many reviews. Reviews already done today count too, and so do sentences
  // that wait for the checker, so new words do not come back as the day goes on; words met today do not count,
  // so meeting some does not stop the rest.
  const metEarlier = new Set(words.filter(w => w.introducedAt && w.introducedAt < startOfDay(now)).map(w => w.id))
  const reviewsToday = [...dueWords, ...reviewedToday].filter(id => metEarlier.has(id)).length
  const room = firstCheckDirection(settings) && reviewsToday <= settings.reviewLimit ? Math.max(0, settings.newPerDay - introducedToday) : 0
  const fresh = words
    .filter(w => w.status === 'active' && !w.introducedAt)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, room)

  return {
    due,
    fresh,
    done: reviewedToday.size,
    waiting: dueWords.size - best.size,
    seconds: due.reduce((n, c) => n + costOf(c), 0) + fresh.length * NEW_WORD_SECONDS,
  }
}

export function planSession(input: PlanInput): Plan {
  const { settings } = input
  const goal = dayGoal(input)

  // 1. Fit the day's reviews into the time, most forgotten first; the rest wait for the next pomodoro.
  const budget = settings.sessionMinutes * 60
  const reviews: CardRec[] = []
  let used = 0
  for (const c of goal.due) {
    if (used + costOf(c) > budget) continue
    reviews.push(c)
    used += costOf(c)
  }

  // 2. The day's new words, as far as the time goes.
  const checkDir = firstCheckDirection(settings)
  const fresh: Word[] = []
  for (const w of goal.fresh) {
    if (used + NEW_WORD_SECONDS > budget && reviews.length + fresh.length > 0) break
    fresh.push(w)
    used += NEW_WORD_SECONDS
  }

  // 3. Interleave: sentences spread among the other reviews, and a new word every third slot; its first check lands three items after Meet.
  const steps: Step[] = []
  const pending: { at: number; step: Step }[] = []
  const rq = spreadUseCards(reviews)
  const nq = fresh.slice()
  while (rq.length || nq.length || pending.length) {
    const ready = pending.findIndex(p => steps.length >= p.at)
    if (ready >= 0) {
      steps.push(pending.splice(ready, 1)[0].step)
      continue
    }
    if (nq.length && (steps.length % 3 === 0 || rq.length === 0)) {
      const w = nq.shift()!
      steps.push({ kind: 'meet', wordId: w.id })
      pending.push({ at: steps.length + 3, step: { kind: 'review', wordId: w.id, cardId: `${w.id}:${checkDir}`, direction: checkDir!, check: true } })
      continue
    }
    if (rq.length) {
      const c = rq.shift()!
      steps.push({ kind: 'review', wordId: c.wordId, cardId: c.id, direction: c.direction })
      continue
    }
    pending.sort((a, b) => a.at - b.at)
    steps.push(pending.shift()!.step)
  }

  return { steps, goal }
}

/**
 * The sentence checker cannot answer at step `index`: that step and the session's later Use-it steps are
 * dropped (their cards keep their schedule). waited: the cards among them not answered yet today, so
 * retries of cards already answered do not count.
 */
export function dropUseSteps(steps: Step[], index: number): { steps: Step[]; waited: number } {
  const isUse = (s: Step) => s.kind !== 'meet' && s.direction === 'use'
  const rest = steps.slice(index + 1)
  const waited = [steps[index], ...rest.filter(isUse)].filter(s => s?.kind === 'review').length
  return { steps: [...steps.slice(0, index + 1), ...rest.filter(s => !isUse(s))], waited }
}

/**
 * Time is up with `next` as the next step: only the checks and extra tries of words already started are
 * still asked; every other card waits for the next pomodoro.
 */
export function wrapUpSteps(steps: Step[], next: number): Step[] {
  const ahead = steps.slice(next)
  const notMet = new Set(ahead.filter(s => s.kind === 'meet').map(s => s.wordId))
  return [...steps.slice(0, next), ...ahead.filter(s => s.kind === 'retry' || (s.kind === 'review' && s.check && !notMet.has(s.wordId)))]
}

/** Put a retry of a missed card a few steps later (or at the end if the session is short). */
export function insertRetry(steps: Step[], index: number, step: Step, gap = 4): Step[] {
  const at = Math.min(steps.length, index + 1 + gap)
  return [...steps.slice(0, at), step, ...steps.slice(at)]
}
