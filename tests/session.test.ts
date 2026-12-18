import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { mergeSettings } from '../src/lib/db'
import { insertRetry, planSession, wrapUpSteps, type Plan, type PlanInput, type Step } from '../src/lib/session'
import { countedDays, dueForecast, streak, stageOf } from '../src/lib/stats'
import { DEFAULT_SETTINGS, PRACTICE_RANGE, type CardRec, type Direction, type ReviewRec, type Word } from '../src/lib/types'

const now = new Date('2026-11-22T16:00:00')
const yesterday = new Date('2026-11-21T10:00:00')

function word(id: string, opts: Partial<Word> = {}): Word {
  return {
    id, word: id, pos: 'noun', definition: `meaning of ${id}`, originalDefinition: '', examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: [id], stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: 'Parent', status: 'active', mySentence: '', hook: '',
    sourceUrl: '', createdAt: new Date('2026-11-01T10:00:00'), updatedAt: new Date('2026-11-01T10:00:00'), ...opts,
  }
}
function card(wordId: string, direction: Direction, dueAt: Date, strengthDays = 5): CardRec {
  return { id: `${wordId}:${direction}`, wordId, direction, fsrs: {} as CardRec['fsrs'], dueAt, strengthDays, reps: 1, lapses: 0 }
}
function input(over: Partial<PlanInput>): PlanInput {
  return { now, words: [], cards: [], reviewedToday: new Set(), introducedToday: 0, settings: DEFAULT_SETTINGS, recall: () => 0.8, ...over }
}
/** The words a plan meets, and how many reviews it asks (first checks of new words not counted). */
const meets = (p: Plan) => p.steps.flatMap(s => (s.kind === 'meet' ? [s.wordId] : []))
const reviews = (p: Plan) => p.steps.filter(s => s.kind === 'review' && !s.check).length

describe('planSession', () => {
  it('puts the most-forgotten word first and asks one direction per word', () => {
    const words = [word('a', { introducedAt: yesterday }), word('b', { introducedAt: yesterday })]
    const cards = [card('a', 'hear', yesterday), card('a', 'see', yesterday), card('b', 'recall', yesterday)]
    const recall = (c: CardRec) => ({ 'a:hear': 0.7, 'a:see': 0.5, 'b:recall': 0.3 })[c.id] ?? 1
    const plan = planSession(input({ words, cards, recall, settings: { ...DEFAULT_SETTINGS, newPerDay: 0 } }))
    expect(plan.steps.map(s => (s.kind === 'meet' ? s.wordId : s.cardId))).toEqual(['b:recall', 'a:see'])
  })

  it('introduces new words with a first check three steps after Meet', () => {
    const met = ['a', 'b', 'c', 'd'].map(id => word(id, { introducedAt: yesterday }))
    const seeds = [word('n1', { createdAt: new Date('2026-11-20') }), word('n2', { createdAt: new Date('2026-11-21') })]
    const cards = met.map(w => card(w.id, 'see', yesterday))
    const plan = planSession(input({ words: [...met, ...seeds], cards }))
    const order = plan.steps.map(s => (s.kind === 'meet' ? `meet:${s.wordId}` : s.kind === 'review' && s.check ? `check:${s.wordId}` : s.cardId))
    const meet1 = order.indexOf('meet:n1')
    expect(order.indexOf('check:n1') - meet1).toBe(4)
    expect(meets(plan)).toEqual(['n1', 'n2'])
  })

  it('respects the daily new-word limit and the backlog limit', () => {
    const seeds = Array.from({ length: 12 }, (_, i) => word(`s${i}`))
    expect(meets(planSession(input({ words: seeds, introducedToday: 6 })))).toHaveLength(2)
    const met = Array.from({ length: 70 }, (_, i) => word(`m${i}`, { introducedAt: yesterday }))
    const cards = met.map(w => card(w.id, 'see', yesterday))
    const plan = planSession(input({ words: [...met, ...seeds], cards }))
    expect(meets(plan)).toHaveLength(0)
    expect(reviews(plan)).toBe(45) // 15 minutes at 20 seconds a card
  })

  it('skips paused words, disabled directions and words already practised today', () => {
    const words = [word('a', { introducedAt: yesterday }), word('b', { introducedAt: yesterday, status: 'paused' }), word('c', { introducedAt: yesterday })]
    const cards = [card('a', 'hear', yesterday), card('b', 'see', yesterday), card('c', 'see', yesterday)]
    const settings = { ...DEFAULT_SETTINGS, newPerDay: 0, directions: { hear: false, see: true, recall: true, use: false } }
    expect(planSession(input({ words, cards, settings })).steps).toEqual([{ kind: 'review', wordId: 'c', cardId: 'c:see', direction: 'see' }])
    expect(planSession(input({ words, cards, settings, reviewedToday: new Set(['c']) })).steps).toEqual([])
  })

  it('inserts a retry a few steps later', () => {
    const steps = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ kind: 'meet' as const, wordId: id }))
    const out = insertRetry(steps, 0, { kind: 'retry', wordId: 'a', cardId: 'a:see', direction: 'see', attempt: 1 })
    expect(out.findIndex(s => s.kind === 'retry')).toBe(5)
  })
})

describe('wrapUpSteps', () => {
  it('keeps only the checks and extra tries of words already started when time is up', () => {
    const review = (wordId: string, check?: boolean): Step => ({ kind: 'review', wordId, cardId: `${wordId}:see`, direction: 'see', ...(check ? { check } : {}) })
    const retry: Step = { kind: 'retry', wordId: 'a', cardId: 'a:see', direction: 'see', attempt: 1 }
    const steps: Step[] = [review('a'), { kind: 'meet', wordId: 'n1' }, review('b'), retry, review('n1', true), { kind: 'meet', wordId: 'n2' }, review('n2', true)]
    expect(wrapUpSteps(steps, 2)).toEqual([steps[0], steps[1], retry, review('n1', true)])
    expect(wrapUpSteps(steps, steps.length)).toEqual(steps)
  })
})

describe('stats', () => {
  it('uses the weakest direction for the stage', () => {
    const w = word('a', { introducedAt: yesterday })
    const cards = [card('a', 'hear', now, 30), card('a', 'see', now, 100), card('a', 'recall', now, 2)]
    expect(stageOf(w, cards, DEFAULT_SETTINGS)).toBe(1)
    expect(stageOf(w, cards, { ...DEFAULT_SETTINGS, directions: { hear: true, see: true, recall: false, use: false } })).toBe(3)
    expect(stageOf(word('b'), cards, DEFAULT_SETTINGS)).toBe(0)
  })
  it('forecasts one direction per word per day, starting tomorrow for words done today', () => {
    const w = word('a', { introducedAt: yesterday })
    const cards = [card('a', 'hear', yesterday), card('a', 'see', yesterday), card('a', 'recall', yesterday)]
    expect(dueForecast([w], cards, DEFAULT_SETTINGS, now).map(d => d.count)).toEqual([1, 1, 1, 0, 0, 0, 0])
    expect(dueForecast([w], cards, DEFAULT_SETTINGS, now, new Set(['a'])).map(d => d.count)).toEqual([0, 1, 1, 1, 0, 0, 0])
  })
  it('counts the streak back from today or yesterday', () => {
    const r = (d: string): ReviewRec => ({ id: d, cardId: 'a:see', wordId: 'a', direction: 'see', at: new Date(d), grade: 3, correct: true, graded: true, answer: '', ms: 1, hints: 0, format: 'choice', device: 'test' })
    const days = (...at: string[]) => streak(countedDays(at.map(r), null), now)
    expect(days('2026-11-20T09:00:00', '2026-11-21T09:00:00')).toBe(2)
    expect(days('2026-11-21T09:00:00', '2026-11-22T09:00:00')).toBe(2)
    expect(days('2026-11-19T09:00:00')).toBe(0)
  })
})

describe('review: wider practice settings', () => {
  const seeds = Array.from({ length: 40 }, (_, i) => word(`s${i}`))
  const plan = (newPerDay: number, sessionMinutes: number, due = 0) => {
    const met = Array.from({ length: due }, (_, i) => word(`m${i}`, { introducedAt: yesterday }))
    return planSession(input({ words: [...met, ...seeds], cards: met.map(w => card(w.id, 'see', yesterday)), settings: { ...DEFAULT_SETTINGS, newPerDay, sessionMinutes } }))
  }

  it('fits new words into the time: about a minute each', () => {
    expect(meets(plan(30, 5))).toHaveLength(5)
    expect(meets(plan(30, 60))).toHaveLength(30)
    // 14 reviews fill a 5-minute session, so new words wait for the next one.
    expect(meets(plan(30, 5, 14))).toHaveLength(0)
    expect(meets(plan(30, 60, DEFAULT_SETTINGS.reviewLimit + 1))).toHaveLength(0)
  })

  it('keeps stored values within what Settings offers', () => {
    expect(PRACTICE_RANGE.newPerDay).toEqual({ min: 0, max: 30, step: 1 })
    expect(mergeSettings({ newPerDay: 99 }).newPerDay).toBe(30)
    expect(mergeSettings({ newPerDay: -3 }).newPerDay).toBe(0)
    expect(mergeSettings({ newPerDay: 7.6 }).newPerDay).toBe(8)
    expect(mergeSettings({ newPerDay: 'lots' }).newPerDay).toBe(DEFAULT_SETTINGS.newPerDay)
    expect(mergeSettings({ newPerDay: 10, sessionMinutes: 20 })).toMatchObject({ newPerDay: 10, sessionMinutes: 20 })
  })
})
