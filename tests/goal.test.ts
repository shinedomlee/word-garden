import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addWord, buildTodayPlan, checkGoal, db, eraseEverything, exportData, finishPomodoro, getGoalDays, getPomodoro, importData, mergeSettings,
  noteChecker, saveDirections, saveSettings, settlePomodoro, stageAnswer, stageOp, startPomodoro, updateWord,
} from '../src/lib/db'
import { blankDraft } from '../src/lib/drafts'
import { goalAfterText, goalLeft, goalText, goalTimeText, pomodorosFor, waitingText } from '../src/lib/pomodoro'
import { dayGoal, planSession, type DayGoal, type Plan, type PlanInput } from '../src/lib/session'
import { countedDays, streak } from '../src/lib/stats'
import { DEFAULT_SETTINGS, PRACTICE_RANGE, type CardRec, type Direction, type GoalDays, type ReviewRec, type Settings, type Word } from '../src/lib/types'
import { addDays, dayKey } from '../src/lib/util'

const now = new Date('2026-12-14T16:00:00')
const lastWeek = addDays(now, -7)
const yesterday = addDays(now, -1)

const word = (id: string, over: Partial<Word> = {}): Word =>
  ({ ...blankDraft(id, DEFAULT_SETTINGS), id, status: 'active', createdAt: lastWeek, updatedAt: lastWeek, ...over })
const card = (wordId: string, direction: Direction = 'see', dueAt = yesterday): CardRec =>
  ({ id: `${wordId}:${direction}`, wordId, direction, fsrs: {} as CardRec['fsrs'], dueAt, strengthDays: 5, reps: 1, lapses: 0 })
const many = (n: number, name: string, over: Partial<Word> = {}) => Array.from({ length: n }, (_, i) => word(`${name}${i}`, over))
/** A garden with `due` words to review today and `fresh` words not met yet. */
function garden(due: number, fresh: number, settings: Partial<Settings> = {}): PlanInput {
  const met = many(due, 'm', { introducedAt: lastWeek })
  return {
    now, words: [...met, ...many(fresh, 'n')], cards: met.map(w => card(w.id)), reviewedToday: new Set(), introducedToday: 0,
    settings: { ...DEFAULT_SETTINGS, ...settings }, recall: () => 0.8,
  }
}
/** The words a plan meets, and how many reviews it asks (first checks of new words not counted). */
const meets = (p: Plan) => p.steps.flatMap(s => (s.kind === 'meet' ? [s.wordId] : []))
const reviews = (p: Plan) => p.steps.filter(s => s.kind === 'review' && !s.check).length
const size = (g: DayGoal) => [g.due.length, g.fresh.length]

describe('the goal of a day', () => {
  it('is every review due and the new words of the day, however long a pomodoro is', () => {
    for (const sessionMinutes of [10, 25]) expect(size(dayGoal(garden(50, 20, { sessionMinutes })))).toEqual([50, 8])
    // 50 reviews at 20 seconds, 8 new words at a minute
    expect(dayGoal(garden(50, 20)).seconds).toBe(50 * 20 + 8 * 60)
    expect(size(dayGoal(garden(0, 0)))).toEqual([0, 0])
  })

  it('is what a pomodoro is filled from: the plan shows both', () => {
    const plan = planSession(garden(50, 20, { sessionMinutes: 10 }))
    expect(reviews(plan)).toBe(30)
    expect(meets(plan)).toEqual([])
    expect(size(plan.goal)).toEqual([50, 8])
  })

  it('stays the same size while Chris works through it, one pomodoro after another', () => {
    const g = garden(50, 20, { sessionMinutes: 10 })
    const total = (x: PlanInput) => { const d = dayGoal(x); return d.done + goalLeft(d) }
    let pomodoros = 0
    while (goalLeft(dayGoal(g)) > 0) {
      for (const step of planSession(g).steps) {
        if (step.kind === 'meet') {
          const w = g.words.find(x => x.id === step.wordId)!
          w.introducedAt = now
          g.introducedToday++
          g.cards.push(card(w.id, 'see', now))
        } else g.reviewedToday.add(step.wordId)
        expect(total(g)).toBe(58)
      }
      pomodoros++
    }
    expect(dayGoal(g)).toMatchObject({ done: 58, seconds: 0 })
    expect(pomodoros).toBe(3) // 24 minutes and 40 seconds, 10 minutes at a time
    expect(pomodorosFor(dayGoal(garden(50, 20)).seconds, 10)).toBe(3)
  })

  it('counts a word that was met but not checked yet as still to do', () => {
    const g = garden(0, 0)
    g.words.push(word('n', { introducedAt: now }))
    g.cards.push(card('n', 'see', now))
    g.introducedToday = 1
    expect(goalLeft(dayGoal(g))).toBe(1)
  })

  it('works out a big garden quickly', () => {
    const g = garden(2000, 2000)
    const t = performance.now()
    dayGoal(g)
    expect(performance.now() - t).toBeLessThan(100)
  })
})

describe('the review limit', () => {
  const freshWith = (due: number, reviewLimit: number) => dayGoal(garden(due, 20, { reviewLimit })).fresh.length

  it('stops new words on a day with more reviews than it, never the reviews', () => {
    expect(DEFAULT_SETTINGS.reviewLimit).toBe(60)
    expect(freshWith(60, 60)).toBe(8)
    expect(freshWith(61, 60)).toBe(0)
    expect(freshWith(61, 80)).toBe(8)
    expect(freshWith(21, 20)).toBe(0)
    expect(dayGoal(garden(200, 20)).due).toHaveLength(200)
  })

  it('looks at the whole day: new words do not come back once some reviews are done', () => {
    const g = garden(70, 20)
    g.reviewedToday = new Set(g.words.slice(0, 45).map(w => w.id))
    expect(size(dayGoal(g))).toEqual([25, 0])
    // Pausing a word that was answered today does not bring them back either.
    g.words = g.words.map((w, i) => (i < 45 ? { ...w, status: 'paused' as const } : w))
    expect(dayGoal(g).fresh).toHaveLength(0)
  })

  it('does not count the new words themselves: meeting some does not stop the rest', () => {
    const g = garden(58, 20)
    const met = g.words.filter(w => w.id.startsWith('n')).slice(0, 5)
    met.forEach((w, i) => {
      w.introducedAt = now
      if (i < 3) g.reviewedToday.add(w.id)
      else g.cards.push(card(w.id, 'see', now))
    })
    g.introducedToday = 5
    expect(dayGoal(g).fresh).toHaveLength(3)
  })

  it('still counts the sentences that wait for the checker, so new words do not appear when it fails', () => {
    const g = garden(62, 20, { directions: { ...DEFAULT_SETTINGS.directions, use: true } })
    g.cards = g.cards.map((c, i) => (i < 5 ? card(c.wordId, 'use') : c))
    expect(size(dayGoal(g))).toEqual([62, 0])
    const goal = dayGoal({ ...g, sentencesWait: true })
    expect(size(goal)).toEqual([57, 0])
    expect(goal.waiting).toBe(5)
    expect(dayGoal(g).waiting).toBe(0)
  })

  it('is kept within what Settings offers; anything else becomes the default', () => {
    expect(PRACTICE_RANGE.reviewLimit).toEqual({ min: 20, max: 150, step: 10 })
    const read = (reviewLimit?: unknown) => mergeSettings({ reviewLimit }).reviewLimit
    expect([80, 5, 9999, undefined, 'lots', NaN, null].map(read)).toEqual([80, 20, 150, 60, 60, 60, 60])
    expect(mergeSettings(undefined).reviewLimit).toBe(60)
  })
})

describe('what Chris reads about the goal', () => {
  const goal = (due: number, fresh: number, done = 0): DayGoal =>
    ({ due: many(due, 'm').map(w => card(w.id)), fresh: many(fresh, 'n'), done, waiting: 0, seconds: due * 20 + fresh * 60 })

  it('says what is left and about how many pomodoros it takes', () => {
    expect(goalText(goal(45, 8))).toBe('8 new words · 45 reviews')
    expect(goalText(goal(1, 0))).toBe('1 review')
    expect(goalText(goal(0, 1))).toBe('1 new word')
    expect(goalTimeText(goal(45, 8), 15)).toBe('About 23 minutes: 2 pomodoros of 15 minutes.')
    expect(goalTimeText(goal(1, 0), 15)).toBe('About 1 minute: 1 pomodoro of 15 minutes.')
    expect(goalTimeText(goal(0, 8, 45), 15)).toBe('45 of 53 words done. About 1 more pomodoro.')
    expect(goalTimeText(goal(60, 8, 45), 10)).toBe('45 of 113 words done. About 3 more pomodoros.')
  })

  it('says after a pomodoro what is left of the goal, or that it is done', () => {
    expect(goalAfterText(goal(0, 8, 45), 15)).toBe("8 more words to finish today's goal: about 1 more pomodoro. Go on now, or take a break and come back when you are ready.")
    expect(goalAfterText(goal(1, 0, 45), 15)).toMatch(/^1 more word to finish/)
    expect(goalAfterText(goal(0, 0, 53), 15)).toBe("Today's goal is done.")
  })

  it('says when sentences wait for the checker', () => {
    expect(waitingText({ ...goal(0, 0, 3), waiting: 1 })).toBe("The sentence checker couldn't be reached, so 1 sentence waits for another day.")
    expect(waitingText({ ...goal(0, 0, 3), waiting: 2 })).toMatch(/2 sentences wait for another day/)
    expect(waitingText(goal(0, 0, 3))).toBe('')
  })

  it('never promises less than one pomodoro', () => {
    expect([1, 900, 901, 1800].map(s => pomodorosFor(s, 15))).toEqual([1, 1, 2, 2])
  })
})

describe('the streak', () => {
  const on = (d: string): ReviewRec => ({ id: d, cardId: 'a:see', wordId: 'a', direction: 'see', at: new Date(`${d}T09:00:00`), grade: 3, correct: true, graded: true, answer: '', ms: 1, hints: 0, format: 'choice', device: 'test' })
  const days = (reviews: string[], goals: GoalDays | null) => streak(countedDays(reviews.map(on), goals), now)

  it('counts a day only when its goal was finished', () => {
    const since = '2026-12-01'
    expect(days(['2026-12-12', '2026-12-13'], { since, days: ['2026-12-12', '2026-12-13'] })).toBe(2)
    // Practiced on the 13th, but not all of it.
    expect(days(['2026-12-12', '2026-12-13'], { since, days: ['2026-12-12'] })).toBe(0)
    expect(days(['2026-12-12', '2026-12-13', '2026-12-14'], { since, days: ['2026-12-12', '2026-12-14'] })).toBe(1)
  })

  it('is not broken by today while its goal is not finished yet', () => {
    const goals = { since: '2026-12-01', days: ['2026-12-12', '2026-12-13'] }
    expect(days(['2026-12-12', '2026-12-13', '2026-12-14'], goals)).toBe(2)
    expect(countedDays([on('2026-12-14')], goals).has('2026-12-14')).toBe(false)
  })

  it('keeps the days from before daily goals: there any practice counts', () => {
    const before = ['2026-12-10', '2026-12-11', '2026-12-12']
    expect(days(before, { since: '2026-12-13', days: ['2026-12-13'] })).toBe(4)
    expect(days([...before, '2026-12-13'], null)).toBe(4) // the app has not looked at a goal yet
  })
})

describe('checkGoal', () => {
  const add = (text: string) => addWord({ ...blankDraft(text, DEFAULT_SETTINGS), definition: `meaning of ${text}` })
  const known = async (text: string, dir: Direction = 'see') => {
    const id = await add(text)
    await updateWord(id, { introducedAt: lastWeek })
    for (const c of await db.cards.where('wordId').equals(id).toArray()) await db.cards.update(c.id, { dueAt: c.direction === dir ? yesterday : addDays(now, 30) })
    return id
  }
  /** One pomodoro in which these words are answered. */
  const practice = async (ids: string[], at = now, activeMs = 1) => {
    const p = await startPomodoro(15, at)
    for (const id of ids) await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, { grade: 3, correct: true, graded: true, answer: 'x', ms: 1, hints: 0, format: 'choice', now: at }, activeMs)
    return p
  }
  const counted = async () => (await getGoalDays())?.days ?? null

  beforeEach(eraseEverything)

  it('counts the day once everything is done, not after the first pomodoro', async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    expect(goalLeft((await checkGoal(now))!)).toBe(2)
    await finishPomodoro((await practice([a])).id, now)
    expect(await checkGoal(now)).toMatchObject({ done: 1 })
    expect(await counted()).toEqual([])
    const p = await practice([b])
    expect(goalLeft((await checkGoal(now))!)).toBe(1) // done, but not saved yet
    expect(await counted()).toEqual([])
    await finishPomodoro(p.id, now)
    expect(await checkGoal(now)).toMatchObject({ done: 2, due: [], fresh: [] })
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('needs the new words too', async () => {
    const id = await add('reluctant')
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'meet', wordId: id, checkDir: 'see', own: '', at: now }, 1)
    await finishPomodoro(p.id, now)
    await checkGoal(now)
    expect(await counted()).toEqual([]) // met, not checked
    await finishPomodoro((await practice([id])).id, now)
    await checkGoal(now)
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('starts the rule tomorrow, so the streak so far is kept', async () => {
    await known('harbor')
    await checkGoal(now)
    expect(await getGoalDays()).toEqual({ since: dayKey(addDays(now, 1)), days: [] })
    await checkGoal(addDays(now, 5))
    expect((await getGoalDays())!.since).toBe(dayKey(addDays(now, 1)))
  })

  it('records a day once, however often and however many at once', async () => {
    await finishPomodoro((await practice([await known('harbor')])).id, now)
    await Promise.all([checkGoal(now), checkGoal(now), checkGoal(now)])
    await checkGoal(now)
    expect(await counted()).toEqual([dayKey(now)])
    await Promise.all([checkGoal(addDays(now, 1)), checkGoal(addDays(now, 2))])
    expect((await counted())!.sort()).toEqual([0, 1, 2].map(n => dayKey(addDays(now, n))))
  })

  it('keeps a finished day when words are added later that day', async () => {
    await finishPomodoro((await practice([await known('harbor')])).id, now)
    await checkGoal(now)
    await add('lantern')
    expect(goalLeft((await checkGoal(now))!)).toBe(1)
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('does not count a day for a garden with nothing to practice in it', async () => {
    await checkGoal(now)
    expect(await counted()).toEqual([])
    await addWord({ ...blankDraft('later', DEFAULT_SETTINGS), definition: '' }, 'inbox')
    await saveSettings({ newPerDay: 0 })
    await add('lantern')
    await checkGoal(now)
    expect(await counted()).toEqual([])
  })

  it('does not wait for sentences the checker cannot look at', async () => {
    const id = await known('harbor', 'use')
    await saveDirections({ ...DEFAULT_SETTINGS.directions, use: true })
    await db.cards.update(`${id}:use`, { dueAt: yesterday, reps: 1 })
    expect(goalLeft((await checkGoal(now))!)).toBe(1)
    expect(await counted()).toEqual([])
    await noteChecker(false, now)
    expect(await checkGoal(now)).toMatchObject({ due: [], waiting: 1 })
    expect(await counted()).toEqual([dayKey(now)])
    // Only for that day, and only until it answers again.
    expect(goalLeft((await checkGoal(addDays(now, 1)))!)).toBe(1)
    await noteChecker(true, now)
    expect(goalLeft((await checkGoal(now))!)).toBe(1)
  })

  it('remembers on the next day that the checker was down when a pomodoro was done', async () => {
    const [a, b] = [await known('harbor'), await known('meander', 'use')]
    await saveDirections({ ...DEFAULT_SETTINGS.directions, use: true })
    await db.cards.update(`${b}:use`, { dueAt: yesterday, reps: 1 })
    await noteChecker(false, now)
    await practice([a], now, 15 * 60_000)
    expect(await settlePomodoro(addDays(now, 1))).toBe('saved')
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('counts the day a pomodoro was started when it is only saved the next day', async () => {
    // Time was up and everything was answered, but the app was closed before the last screen.
    await practice([await known('harbor')], now, 15 * 60_000)
    expect(await settlePomodoro(addDays(now, 1))).toBe('saved')
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('starts the rule after the day of the update, also when the first goal looked at is an older one', async () => {
    await practice([await known('harbor')], now, 15 * 60_000)
    const updateDay = addDays(now, 2)
    expect(await settlePomodoro(updateDay)).toBe('saved')
    expect(await getGoalDays()).toEqual({ since: dayKey(addDays(updateDay, 1)), days: [dayKey(now)] })
  })

  it('counts the day a pomodoro was started when it ends after midnight', async () => {
    const id = await known('harbor')
    const late = new Date('2026-12-14T23:55:00')
    const p = await practice([id], late)
    await finishPomodoro(p.id, new Date('2026-12-15T00:04:00'))
    expect(await counted()).toEqual(['2026-12-14'])
  })

  it("saves a pomodoro that emptied the day's goal when the app was closed before the last Next", async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    await practice([a, b], now, 8 * 60_000)
    expect(await settlePomodoro(now)).toBe('open') // the same day Chris just goes on
    expect(await settlePomodoro(addDays(now, 1))).toBe('saved')
    expect(await db.reviews.count()).toBe(2)
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('counts a day with nothing planned because every word is paused', async () => {
    await updateWord(await known('harbor'), { status: 'paused' })
    await checkGoal(now)
    expect(await counted()).toEqual([dayKey(now)])
  })

  it('answers null when the garden cannot be read, and leaves practice alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fail = vi.spyOn(db.words, 'toArray').mockRejectedValue(new Error('disk'))
    expect(await checkGoal(now)).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    fail.mockRestore()
    warn.mockRestore()
  })

  it('is part of a backup; an older or damaged one starts the rule tomorrow', async () => {
    await finishPomodoro((await practice([await known('harbor')])).id, now)
    await checkGoal(now)
    const kept = await getGoalDays()
    const backup = JSON.parse(await exportData())
    await eraseEverything()
    await importData(JSON.stringify(backup))
    expect(await getGoalDays()).toEqual(kept)

    const fresh = { since: dayKey(addDays(new Date(), 1)), days: [] }
    for (const goalDays of [undefined, null, 'x', { since: 5, days: [] }, { since: '2026-12-01' }]) {
      await importData(JSON.stringify({ ...backup, goalDays }))
      expect(await getGoalDays()).toEqual(fresh)
    }
    await importData(JSON.stringify({ ...backup, goalDays: { since: '2026-12-01', days: ['2026-12-02', 7, 'soon'] } }))
    expect(await getGoalDays()).toEqual({ since: '2026-12-01', days: ['2026-12-02'] })
  })

  it('gives the same goal before a pomodoro and while one is running', async () => {
    const ids = [await known('harbor'), await known('meander'), await known('lantern')]
    await practice(ids.slice(0, 1))
    const running = (await buildTodayPlan(now, { pomodoro: await getPomodoro() })).plan.goal
    expect([running.done, goalLeft(running)]).toEqual([1, 2])
  })
})
