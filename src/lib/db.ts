import Dexie, { type EntityTable } from 'dexie'
import { applyReview, getScheduler, newFsrsCard, recallChance, reviveFsrsCard, type Scheduler } from './fsrs'
import { fetchFreeDictionary, fetchSimpleWiktionary, fetchWiktionary, type LookupResult } from './dictionary'
import {
  DEFAULT_SETTINGS,
  POMODORO_MINUTES,
  PRACTICE_RANGE,
  DIRECTIONS,
  type AnswerFormat,
  type CardRec,
  type Direction,
  type GoalDays,
  type Grade,
  type ReviewRec,
  type Sense,
  type Settings,
  type SlipKind,
  type Word,
  type WordStatus,
} from './types'
import { addDays, cardIdFor, DAY, dayKey, deviceName, startOfDay, uid } from './util'
import { fitsChecker } from './sentenceCheck'
import { cleanRestarts, type Restart } from './restart'
import { applyOps, goalLeft, isEarned, isOpen, markChecks, minutesLeft, wordIdOf, type Garden, type Pomodoro, type PracticeOp } from './pomodoro'
import { meetingDue, planSession, spreadFirstSentences, type DayGoal, type Plan } from './session'

interface KV { key: string; value: unknown }
/**
 * Which Notion row holds each word. version is the word's updatedAt (ms) when it last matched the row;
 * deleted marks a word removed on this device whose row still has to go to the Notion trash.
 */
export interface SyncRec { wordId: string; pageId: string; version: number; deleted?: boolean }
interface Lookup { word: string; data: LookupResult | null; simple: Sense[]; at: Date }

class WordGardenDB extends Dexie {
  words!: EntityTable<Word, 'id'>
  cards!: EntityTable<CardRec, 'id'>
  reviews!: EntityTable<ReviewRec, 'id'>
  kv!: EntityTable<KV, 'key'>
  lookups!: EntityTable<Lookup, 'word'>
  sync!: EntityTable<SyncRec, 'wordId'>

  constructor() {
    super('word-garden')
    this.version(1).stores({
      words: 'id, status, word, createdAt',
      cards: 'id, wordId, dueAt',
      reviews: 'id, at, wordId, cardId',
      kv: 'key',
      lookups: 'word',
    })
    this.version(2).stores({ sync: 'wordId' })
  }
}

export const db = new WordGardenDB()

/* ---------- change notices (Notion sync listens) ---------- */

const listeners = new Set<() => void>()
/** Run cb after words or cards change on this device. Returns an unsubscribe function. */
export function onLocalChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
export function notifyChange(): void {
  for (const cb of listeners) cb()
}

/* ---------- settings ---------- */

/** A number kept within its Settings range, on a step; anything that is not a number gives the default. */
function inRange(v: unknown, r: { min: number; max: number; step: number }, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.min(r.max, Math.max(r.min, Math.round(v / r.step) * r.step))
}

/** The choice nearest to a stored number; anything that is not a number gives the default. */
function nearest(v: unknown, choices: readonly number[], fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return choices.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best))
}

/** Stored settings (or a backup's) over the defaults, with the practice amounts kept within range. */
export function mergeSettings(value: unknown): Settings {
  const v = (value ?? {}) as Partial<Settings>
  return {
    ...DEFAULT_SETTINGS,
    ...v,
    directions: { ...DEFAULT_SETTINGS.directions, ...(v.directions ?? {}) },
    newPerDay: inRange(v.newPerDay, PRACTICE_RANGE.newPerDay, DEFAULT_SETTINGS.newPerDay),
    reviewLimit: inRange(v.reviewLimit, PRACTICE_RANGE.reviewLimit, DEFAULT_SETTINGS.reviewLimit),
    // Older copies of the app had a session length of 5 to 60 minutes.
    sessionMinutes: nearest(v.sessionMinutes, POMODORO_MINUTES, DEFAULT_SETTINGS.sessionMinutes),
  }
}

export async function getSettings(): Promise<Settings> {
  return mergeSettings((await db.kv.get('settings'))?.value)
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  // One transaction, so two quick changes cannot overwrite each other.
  await db.transaction('rw', db.kv, async () => {
    const cur = await getSettings()
    await db.kv.put({ key: 'settings', value: { ...cur, ...patch } })
  })
}

/** Saves which directions are on. Turning Use it on spreads the first sentences of words already met over the coming days. */
export async function saveDirections(directions: Settings['directions'], now = new Date()): Promise<void> {
  const wasOn = (await getSettings()).directions.use
  await saveSettings({ directions })
  if (directions.use && !wasOn) await scheduleFirstSentences(now)
}

/** Gives the never-asked Use-it cards of words met earlier their first-sentence days (see spreadFirstSentences). Returns how many moved. */
export async function scheduleFirstSentences(now = new Date()): Promise<number> {
  const moved = await db.transaction('rw', db.words, db.cards, async () => {
    const cards = spreadFirstSentences(await db.words.toArray(), await db.cards.toArray(), now)
    if (cards.length) await db.cards.bulkPut(cards)
    return cards.length
  })
  if (moved) notifyChange()
  return moved
}

/* ---------- words ---------- */

export type WordDraft = Omit<Word, 'id' | 'createdAt' | 'updatedAt' | 'introducedAt' | 'status'>

export async function addWord(draft: WordDraft, status: WordStatus = 'active'): Promise<string> {
  const s = await getScheduler((await getSettings()).targetRecall)
  const now = new Date()
  const id = uid()
  const word: Word = { ...draft, id, status, createdAt: now, updatedAt: now }
  const cards = missingCards([word], [], s, now)
  await db.transaction('rw', db.words, db.cards, async () => {
    await db.words.add(word)
    await db.cards.bulkAdd(cards)
  })
  notifyChange()
  return id
}

/** A new card for one direction of a word, due now (meeting a word sets when its cards start). */
function newCard(s: Scheduler, wordId: string, direction: Direction, now: Date): CardRec {
  const id = cardIdFor(wordId, direction)
  return { id, wordId, direction, fsrs: newFsrsCard(s, id, now), dueAt: now, strengthDays: 0, reps: 0, lapses: 0 }
}

/**
 * The cards these words do not have yet, one per direction: all of them for a new word; Use it for a word
 * from before it existed. A word already met gets them from the day after it was met, as if met with them.
 * A word too long for the sentence checker gets no Use-it card: it could never be asked.
 */
export function missingCards(words: Word[], cards: CardRec[], s: Scheduler, now: Date): CardRec[] {
  const have = new Set(cards.map(c => c.id))
  const wanted = (w: Word, d: Direction) => !have.has(cardIdFor(w.id, d)) && (d !== 'use' || fitsChecker(w))
  return words.flatMap(w =>
    DIRECTIONS.filter(d => wanted(w, d)).map(d => ({ ...newCard(s, w.id, d, now), dueAt: w.introducedAt ? meetingDue(d, null, w.introducedAt) : now })),
  )
}

/**
 * Gives every word a card for every direction. Run when the app opens and after a sync, for words saved
 * before a direction existed (or synced from a device that had an older app). Returns how many were added.
 */
export async function addMissingCards(now = new Date()): Promise<number> {
  const s = await getScheduler((await getSettings()).targetRecall)
  const added = await db.transaction('rw', db.words, db.cards, async () => {
    const add = missingCards(await db.words.toArray(), await db.cards.toArray(), s, now)
    if (add.length) await db.cards.bulkAdd(add)
    return add.length
  })
  if (added) notifyChange()
  return added
}

export async function updateWord(id: string, patch: Partial<Word>): Promise<void> {
  await db.words.update(id, { ...patch, updatedAt: new Date() })
  notifyChange()
}

export async function deleteWord(id: string): Promise<void> {
  await db.transaction('rw', [db.words, db.cards, db.reviews, db.sync], async () => {
    await db.words.delete(id)
    await db.cards.where('wordId').equals(id).delete()
    await db.reviews.where('wordId').equals(id).delete()
    // Its Notion row goes to the Notion trash at the next sync.
    const rec = await db.sync.get(id)
    if (rec) await db.sync.put({ ...rec, deleted: true })
  })
  notifyChange()
}

export async function findWordByText(text: string): Promise<Word | undefined> {
  const t = text.trim().toLowerCase()
  return (await db.words.toArray()).find(w => w.word.toLowerCase() === t)
}

/* ---------- practice: one pomodoro at a time ---------- */

const POMODORO = 'pomodoro'

/** The running (or interrupted) pomodoro, if any. */
export async function getPomodoro(): Promise<Pomodoro | null> {
  return ((await db.kv.get(POMODORO))?.value as Pomodoro | undefined) ?? null
}
const putPomodoro = (value: Pomodoro) => db.kv.put({ key: POMODORO, value })

/** Leave without saving: everything done in this pomodoro is forgotten. Another one is not touched. */
export async function dropPomodoro(pomodoroId: string): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    if ((await getPomodoro())?.id === pomodoroId) await db.kv.delete(POMODORO)
  })
}

/**
 * Whether nothing was left of the day's goal after this unfinished pomodoro: Chris answered the last card and
 * closed the app before its Next button, so there is nothing unfinished to lose.
 */
export async function emptiedGoal(p: Pomodoro): Promise<boolean> {
  return p.ops.length > 0 && goalLeft((await buildTodayPlan(p.startedAt, { pomodoro: p })).plan.goal) === 0
}

/**
 * Deals with a pomodoro left over from before: an earned one is saved, and so is one from another day that
 * emptied its day's goal; any other one from another day is dropped.
 * 'dropped' only when that lost some work; 'open' when it can still be continued.
 */
export async function settlePomodoro(now = new Date()): Promise<'none' | 'open' | 'saved' | 'dropped'> {
  const p = await getPomodoro()
  if (!p) return 'none'
  if (isOpen(p, now)) return 'open'
  if (p.ops.length && (isEarned(p) || (await emptiedGoal(p)))) return (await finishPomodoro(p.id, now)) ? 'saved' : 'none'
  await dropPomodoro(p.id)
  return p.ops.length ? 'dropped' : 'none'
}

/**
 * Whether the pomodoro left open can be gone back into: nothing is saved or dropped by asking. One whose time
 * is up, or from another day, is settled when practice starts instead, and Today says so.
 */
export async function canReturnToPractice(now = new Date()): Promise<boolean> {
  const p = await getPomodoro()
  return !!p && isOpen(p, now)
}
/** Continues today's unfinished pomodoro, or starts a new one. One with nothing done in it starts over. */
export async function startPomodoro(minutes: number, now = new Date()): Promise<Pomodoro> {
  await settlePomodoro(now)
  return db.transaction('rw', db.kv, async () => {
    const open = await getPomodoro()
    if (open?.ops.length) return open
    const p: Pomodoro = { id: open?.id ?? uid(), startedAt: now, minutes, activeMs: 0, ops: [] }
    await putPomodoro(p)
    return p
  })
}

/** Adds one thing Chris did to the running pomodoro. activeMs: its clock now. */
export async function stageOp(pomodoroId: string, op: PracticeOp, activeMs: number): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    const p = await getPomodoro()
    if (p?.id !== pomodoroId) throw new Error('This pomodoro is no longer running.')
    await putPomodoro({ ...p, activeMs, ops: [...p.ops, op] })
  })
}

/** Keeps the clock when the app is hidden or practice is closed. Nothing to do once the pomodoro has ended. */
export async function saveClock(pomodoroId: string, activeMs: number): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    const p = await getPomodoro()
    if (p?.id === pomodoroId) await putPomodoro({ ...p, activeMs })
  })
}

export interface AnswerInput {
  grade: Grade
  correct: boolean
  graded: boolean
  answer: string
  ms: number
  hints: number
  format: AnswerFormat
  slip?: SlipKind
  now?: Date
}

/**
 * Adds an answer to the running pomodoro. card: as it stands in this pomodoro. Returns the card as it will
 * be saved, so Chris can be told when it comes back.
 */
export async function stageAnswer(pomodoroId: string, card: CardRec, a: AnswerInput, activeMs: number): Promise<CardRec> {
  const s = await getScheduler((await getSettings()).targetRecall)
  const { now: at = new Date(), ...answer } = a
  const review: ReviewRec = { ...answer, id: uid(), cardId: card.id, wordId: card.wordId, direction: card.direction, at, ms: Math.round(a.ms), device: deviceName() }
  await stageOp(pomodoroId, { kind: 'answer', review }, activeMs)
  return a.graded ? applyReview(s, card, a.grade, at) : card
}

/**
 * Saves the pomodoro into the garden and ends it, all or nothing: however often it is called, the work is
 * saved once, and if saving fails it is all still there. It belongs to the day it was started, so that day's
 * goal is looked at afterwards. Returns what was saved, or null when this pomodoro is not running any more.
 */
export async function finishPomodoro(pomodoroId: string, now = new Date()): Promise<{ pomodoro: Pomodoro; cards: CardRec[] } | null> {
  const s = await getScheduler((await getSettings()).targetRecall)
  const done = await db.transaction('rw', db.words, db.cards, db.reviews, db.kv, async () => {
    const pomodoro = await getPomodoro()
    if (pomodoro?.id !== pomodoroId) return null
    const ids = [...new Set(pomodoro.ops.map(wordIdOf))]
    const garden: Garden = {
      words: await db.words.where('id').anyOf(ids).toArray(),
      cards: await db.cards.where('wordId').anyOf(ids).toArray(),
    }
    const after = applyOps(garden, pomodoro.ops, s, now)
    await db.words.bulkPut(after.words)
    await db.cards.bulkPut(after.cards)
    await db.reviews.bulkPut(after.reviews)
    await db.kv.delete(POMODORO)
    return { pomodoro, cards: after.cards, applied: after.done }
  })
  if (!done) return null
  const { pomodoro, applied, cards } = done
  const left = pomodoro.ops.length - applied.length
  if (left) console.warn(`pomodoro: ${left} of ${pomodoro.ops.length} steps were for words removed meanwhile`)
  if (applied.length) notifyChange()
  await checkGoal(now, pomodoro.startedAt)
  return { pomodoro: { ...pomodoro, ops: applied }, cards }
}

/* ---------- today's plan ---------- */

export interface TodayPlan extends Garden { plan: Plan }

const NO_CHECKER = 'noChecker'
/**
 * Remembers whether the sentence checker answers. When it does not, every plan for that day leaves the
 * sentences for another day, so all screens agree and the goal can still be finished.
 */
export async function noteChecker(answers: boolean, now = new Date()): Promise<void> {
  await (answers ? db.kv.delete(NO_CHECKER) : db.kv.put({ key: NO_CHECKER, value: dayKey(now) }))
}

/**
 * Today's plan. Use-it cards wait for another day when the sentence checker cannot answer. pomodoro: a running one, to plan the rest of it: what is already done in it counts as done,
 * and only the minutes left are filled. The words and cards returned include that work.
 */
export async function buildTodayPlan(now = new Date(), opts: { pomodoro?: Pomodoro | null } = {}): Promise<TodayPlan> {
  const saved = await getSettings()
  const sentencesWait = (await db.kv.get(NO_CHECKER))?.value === dayKey(now)
  const settings = opts.pomodoro ? { ...saved, sessionMinutes: minutesLeft(opts.pomodoro) } : saved
  const ops = opts.pomodoro?.ops ?? []
  const s = await getScheduler(settings.targetRecall)
  const [allWords, allCards, answers] = await Promise.all([
    db.words.toArray(),
    db.cards.toArray(),
    db.reviews.where('at').aboveOrEqual(startOfDay(now)).toArray(),
  ])
  const { words, cards, reviews } = applyOps({ words: allWords, cards: allCards }, ops, s, now)
  const reviewedToday = new Set([...answers, ...reviews].filter(r => r.graded).map(r => r.wordId))
  const introducedToday = words.filter(w => w.introducedAt && w.introducedAt >= startOfDay(now)).length
  const plan = planSession({
    now,
    words,
    cards,
    reviewedToday,
    introducedToday,
    settings,
    sentencesWait,
    recall: c => recallChance(s, reviveFsrsCard(c.fsrs), now),
  })
  return { plan: { ...plan, steps: markChecks(plan.steps, ops) }, words, cards }
}

/* ---------- restarts of the page during practice ---------- */
const RESTARTS = 'restarts'
const MAX_RESTARTS = 20
/** The last restarts of the page during practice, oldest first (for Settings). Kept on this device only. */
export async function getRestarts(): Promise<Restart[]> {
  return cleanRestarts((await db.kv.get(RESTARTS))?.value)
}
export async function recordRestart(r: Restart): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    await db.kv.put({ key: RESTARTS, value: [...(await getRestarts()), r].slice(-MAX_RESTARTS) })
  })
}

/* ---------- the day's goal ---------- */

const GOAL_DAYS = 'goalDays'

/** The days whose goal was done, or null while the app has not looked at a goal yet. */
export async function getGoalDays(): Promise<GoalDays | null> {
  return ((await db.kv.get(GOAL_DAYS))?.value as GoalDays | undefined) ?? null
}
/** The rule starts tomorrow, so the streak so far, today included, is kept. */
const newGoalDays = (now: Date): GoalDays => ({ since: dayKey(addDays(now, 1)), days: [] })

/**
 * What is left of the goal of a day (a moment in it; today by default), counting only saved pomodoros. With
 * nothing left, the day is recorded for the streak, for good. Never throws: it answers null when the goal
 * cannot be read or recorded, and practice goes on without it.
 */
export async function checkGoal(now = new Date(), day = now): Promise<DayGoal | null> {
  try {
    const { plan: { goal }, words } = await buildTodayPlan(day)
    // A garden where nothing has been met yet has nothing to finish.
    await recordGoal(now, dayKey(day), goalLeft(goal) === 0 && words.some(w => w.introducedAt))
    return goal
  } catch (e) {
    console.warn("goal: the day's goal could not be checked", e)
    return null
  }
}

async function recordGoal(now: Date, day: string, done: boolean): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    const stored = await getGoalDays()
    const goals = stored ?? newGoalDays(now)
    const add = done && !goals.days.includes(day)
    if (stored && !add) return
    await db.kv.put({ key: GOAL_DAYS, value: add ? { ...goals, days: [...goals.days, day] } : goals })
  })
}

/** A backup's goal days; one without them (made by an older version) or a damaged one starts the rule anew. */
function readGoalDays(value: unknown, now: Date): GoalDays {
  const isDay = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  const v = value as Partial<GoalDays> | null | undefined
  return isDay(v?.since) && Array.isArray(v?.days) ? { since: v.since, days: v.days.filter(isDay) } : newGoalDays(now)
}

/* ---------- dictionary cache ---------- */

export async function cachedLookup(word: string): Promise<{ data: LookupResult | null; simple: Sense[] }> {
  const key = word.trim().toLowerCase()
  const hit = await db.lookups.get(key)
  // "Not found" is never trusted from the cache: the dictionaries grow, and older versions missed capitalized words.
  const found = hit && (hit.data || hit.simple.length)
  if (hit && found && Date.now() - hit.at.getTime() < 30 * DAY) return { data: hit.data, simple: hit.simple }
  const [free, simple] = await Promise.all([fetchFreeDictionary(word), fetchSimpleWiktionary(word).catch(() => [] as Sense[])])
  const data = free ?? (await fetchWiktionary(word).catch(() => null))
  if (data || simple.length) await db.lookups.put({ word: key, data, simple, at: new Date() })
  return { data, simple }
}

/* ---------- backup ---------- */

export async function exportData(): Promise<string> {
  const [settings, words, cards, reviews, goalDays] = await Promise.all([getSettings(), db.words.toArray(), db.cards.toArray(), db.reviews.toArray(), getGoalDays()])
  return JSON.stringify({ app: 'word-garden', version: 1, exportedAt: new Date(), settings, words, cards, reviews, goalDays })
}

const toDate = (v: unknown) => (v ? new Date(v as string) : undefined)

export async function importData(json: string): Promise<{ words: number; reviews: number }> {
  const data = JSON.parse(json) as { app?: string; settings?: unknown; words?: Word[]; cards?: CardRec[]; reviews?: ReviewRec[]; goalDays?: unknown }
  if (data.app !== 'word-garden' || !Array.isArray(data.words) || !Array.isArray(data.cards)) {
    throw new Error('This file is not a Word Garden backup.')
  }
  const words = data.words.map(w => ({ ...w, createdAt: toDate(w.createdAt)!, updatedAt: toDate(w.updatedAt)!, introducedAt: toDate(w.introducedAt) }))
  const cards = data.cards.map(c => ({ ...c, dueAt: toDate(c.dueAt)!, fsrs: reviveFsrsCard(c.fsrs) }))
  const reviews = (data.reviews ?? []).map(r => ({ ...r, at: toDate(r.at)! }))
  const current = await getSettings()
  const s = await getScheduler(current.targetRecall)
  await db.transaction('rw', [db.words, db.cards, db.reviews, db.kv], async () => {
    // Use it needs the AI checker, which is set up per device, so a backup from another device does not change it.
    const restored = mergeSettings(data.settings)
    await Promise.all([db.words.clear(), db.cards.clear(), db.reviews.clear()])
    await db.words.bulkAdd(words)
    // A backup made before a direction existed: its words get that direction's card.
    await db.cards.bulkAdd([...cards, ...missingCards(words, cards, s, new Date())])
    await db.reviews.bulkAdd(reviews)
    // An unfinished pomodoro belongs to the garden that was replaced.
    await db.kv.delete(POMODORO)
    await db.kv.put({ key: GOAL_DAYS, value: readGoalDays(data.goalDays, new Date()) })
    await db.kv.put({ key: 'settings', value: { ...restored, directions: { ...restored.directions, use: current.directions.use } } })
  })
  // Use it is on here: restored words that have not had their first sentence get it a few a day.
  if (current.directions.use) await scheduleFirstSentences()
  notifyChange()
  return { words: words.length, reviews: reviews.length }
}

export async function eraseEverything(): Promise<void> {
  await db.transaction('rw', [db.words, db.cards, db.reviews, db.kv, db.lookups, db.sync], async () => {
    await Promise.all([db.words.clear(), db.cards.clear(), db.reviews.clear(), db.kv.clear(), db.lookups.clear(), db.sync.clear()])
  })
}
