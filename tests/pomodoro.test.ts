import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { needReload, setPracticing } from '../src/appUpdate'
import {
  addWord, buildTodayPlan, db, deleteWord, dropPomodoro, eraseEverything, exportData, finishPomodoro, getPomodoro, importData, mergeSettings,
  onLocalChange, saveClock, settlePomodoro, stageAnswer, stageOp, startPomodoro, updateWord, type AnswerInput,
} from '../src/lib/db'
import { blankDraft } from '../src/lib/drafts'
import { applyReview, getScheduler } from '../src/lib/fsrs'
import { activeFor, canResume, clockText, IDLE_MS, isEarned, losesWork, MAX_TICK_MS, minutesLeft, practiceSummary, tally, workText, type Pomodoro, type PracticeOp } from '../src/lib/pomodoro'
import { wrapUpSteps } from '../src/lib/session'
import { DEFAULT_SETTINGS, POMODORO_MINUTES, type Direction, type ReviewRec } from '../src/lib/types'
import { addDays, startOfDay } from '../src/lib/util'

const now = new Date('2026-12-12T16:00:00')
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000)
const pomodoro = (over: Partial<Pomodoro> = {}): Pomodoro => ({ id: 'p', startedAt: now, minutes: 15, activeMs: 0, ops: [], ...over })
const review = (graded = true, correct = true): PracticeOp => ({
  kind: 'answer',
  review: { id: 'r', cardId: 'w:see', wordId: 'w', direction: 'see', at: now, grade: correct ? 3 : 1, correct, graded, answer: '', ms: 1, hints: 0, format: 'choice', device: 'test' } satisfies ReviewRec,
})
const meet: PracticeOp = { kind: 'meet', wordId: 'n', checkDir: 'see', own: '', at: now }

describe('pomodoro clock', () => {
  it('counts only time on screen with Chris there, and never a sleep', () => {
    expect(activeFor({ sinceMs: 1000, visible: true, idleMs: 0 })).toBe(1000)
    expect(activeFor({ sinceMs: 1000, visible: false, idleMs: 0 })).toBe(0)
    expect(activeFor({ sinceMs: 1000, visible: true, idleMs: IDLE_MS })).toBe(0)
    // The iPad slept between two ticks: the gap is not practice.
    expect(activeFor({ sinceMs: 3_600_000, visible: true, idleMs: 0 })).toBe(MAX_TICK_MS)
    expect(activeFor({ sinceMs: -5, visible: true, idleMs: 0 })).toBe(0) // the clock was set back
  })

  it('is earned when its own length is reached, and says what is left', () => {
    expect(isEarned(pomodoro({ activeMs: 15 * 60_000 - 1 }))).toBe(false)
    expect(isEarned(pomodoro({ activeMs: 15 * 60_000 }))).toBe(true)
    expect(minutesLeft(pomodoro({ activeMs: 5 * 60_000 }))).toBe(10)
    expect(minutesLeft(pomodoro({ activeMs: 99 * 60_000 }))).toBe(0)
    expect(clockText(pomodoro())).toBe('15 min left')
    expect(clockText(pomodoro({ activeMs: 14.2 * 60_000 }))).toBe('1 min left')
    expect(clockText(pomodoro({ activeMs: 15 * 60_000 }))).toBe("Time's up")
  })

  it('can be continued the same day; an earned one is never lost', () => {
    expect(canResume(pomodoro(), at(60))).toBe(true)
    expect(canResume(pomodoro(), addDays(now, 1))).toBe(false)
    expect(canResume(pomodoro({ activeMs: 15 * 60_000 }), addDays(now, 1))).toBe(true)
  })

  it('warns only when leaving would lose something', () => {
    expect(losesWork(pomodoro())).toBe(false)
    expect(losesWork(pomodoro({ ops: [meet] }))).toBe(true)
    expect(losesWork(pomodoro({ ops: [meet], activeMs: 15 * 60_000 }))).toBe(false)
  })

  it('names the work: graded answers and new words, not the extra tries', () => {
    expect(tally([review(), review(), review(false), meet])).toEqual({ answers: 2, newWords: 1 })
    expect(workText({ answers: 12, newWords: 3 })).toBe('12 answers and 3 new words')
    expect(workText({ answers: 1, newWords: 0 })).toBe('1 answer')
    expect(workText({ answers: 0, newWords: 1 })).toBe('1 new word')
  })
})

describe('pomodoro length', () => {
  it('is one of the four choices; an older session length moves to the nearest', () => {
    expect(POMODORO_MINUTES).toEqual([10, 15, 20, 25])
    const snap = (sessionMinutes: unknown) => mergeSettings({ sessionMinutes }).sessionMinutes
    expect([5, 10, 15, 20, 25, 30, 60].map(snap)).toEqual([10, 10, 15, 20, 25, 25, 25])
    expect(snap('lots')).toBe(DEFAULT_SETTINGS.sessionMinutes)
    expect(snap(NaN)).toBe(DEFAULT_SETTINGS.sessionMinutes)
  })
})

describe('a running pomodoro', () => {
  const add = (text: string) => addWord({ ...blankDraft(text, DEFAULT_SETTINGS), definition: `meaning of ${text}` })
  /** A word Chris met last week, due in one direction. */
  const known = async (text: string, dir: Direction = 'see') => {
    const id = await add(text)
    await updateWord(id, { introducedAt: addDays(now, -7) })
    for (const c of await db.cards.where('wordId').equals(id).toArray()) await db.cards.update(c.id, { dueAt: c.direction === dir ? addDays(now, -1) : addDays(now, 30) })
    return id
  }
  const answer = (over: Partial<AnswerInput> = {}): AnswerInput => ({ grade: 3, correct: true, graded: true, answer: 'x', ms: 3000.4, hints: 0, format: 'choice', now, ...over })
  const garden = async () => JSON.stringify([await db.words.orderBy('id').toArray(), await db.cards.orderBy('id').toArray(), await db.reviews.orderBy('id').toArray()])

  beforeEach(eraseEverything)

  it('keeps answers apart from the garden until it finishes, then saves the schedule Chris was shown', async () => {
    const id = await known('harbor')
    const before = await garden()
    let notices = 0
    const off = onLocalChange(() => notices++)
    const p = await startPomodoro(15, now)
    const shown = await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 60_000)
    expect(await garden()).toBe(before)
    expect(notices).toBe(0) // nothing for Notion to sync
    expect((await getPomodoro())!.activeMs).toBe(60_000)

    const done = await finishPomodoro(p.id, at(15))
    off()
    expect(tally(done!.pomodoro.ops)).toEqual({ answers: 1, newWords: 0 })
    const saved = (await db.cards.get(`${id}:see`))!
    expect(saved).toEqual(shown)
    expect(saved.dueAt > now).toBe(true)
    expect(await db.reviews.toArray()).toMatchObject([{ cardId: `${id}:see`, at: now, grade: 3, graded: true, ms: 3000 }])
    expect((await db.words.get(id))!.updatedAt).toEqual(at(15)) // so the change goes to Notion
    expect(notices).toBe(1)
    expect(await getPomodoro()).toBeNull()
  })

  it('leaves no trace when Chris leaves without saving', async () => {
    const id = await known('harbor')
    const before = await garden()
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    await dropPomodoro(p.id)
    expect(await garden()).toBe(before)
    expect(await finishPomodoro(p.id, now)).toBeNull()
    expect(await garden()).toBe(before)
  })

  it('saves a new word, its sentence and its first check, in order', async () => {
    const id = await add('reluctant')
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'meet', wordId: id, checkDir: 'see', own: 'I was reluctant.', at: now }, 1)
    // The plan sees the word as met: only its first check is left today.
    const mid = await buildTodayPlan(now, { pomodoro: await getPomodoro() })
    expect(mid.plan.steps).toMatchObject([{ kind: 'review', cardId: `${id}:see` }])
    await stageAnswer(p.id, mid.cards.find(c => c.id === `${id}:see`)!, answer({ now: at(1) }), 2)
    await finishPomodoro(p.id, at(2))
    expect(await db.words.get(id)).toMatchObject({ introducedAt: now, mySentence: 'I was reluctant.' })
    expect((await db.cards.get(`${id}:see`))!.reps).toBe(1)
    expect((await db.cards.get(`${id}:hear`))!.dueAt).toEqual(startOfDay(addDays(now, 1)))
  })

  it('keeps a good Use it sentence only for a word that has none', async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    await updateWord(b, { mySentence: 'The river meanders.' })
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'sentence', wordId: a, text: 'Boats sleep in the harbor.' }, 1)
    await stageOp(p.id, { kind: 'sentence', wordId: b, text: 'Another one.' }, 2)
    await finishPomodoro(p.id, now)
    expect((await db.words.get(a))!.mySentence).toBe('Boats sleep in the harbor.')
    expect((await db.words.get(b))!.mySentence).toBe('The river meanders.')
  })

  it('practises an extra try without changing the schedule', async () => {
    const id = await known('harbor')
    const card = (await db.cards.get(`${id}:see`))!
    const p = await startPomodoro(15, now)
    expect(await stageAnswer(p.id, card, answer({ graded: false }), 1)).toEqual(card)
    await finishPomodoro(p.id, now)
    expect(await db.cards.get(card.id)).toEqual(card)
    expect(await db.reviews.count()).toBe(1)
  })

  it('continues after the app was closed: same pomodoro, answered words not asked again', async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${a}:see`))!, answer(), 120_000)
    await saveClock(p.id, 180_000)
    // Reopened later, with another length set meanwhile: the running one keeps its own.
    const again = await startPomodoro(25, at(60))
    expect(again).toMatchObject({ id: p.id, minutes: 15, activeMs: 180_000 })
    const { plan } = await buildTodayPlan(at(60), { pomodoro: again })
    expect(plan.steps.map(s => s.wordId)).toEqual([b])
  })

  it('plans only for the minutes left, and finds more cards when there is time', async () => {
    for (let i = 0; i < 9; i++) await known(`word${i}`)
    const steps = async (activeMs: number) => (await buildTodayPlan(now, { pomodoro: pomodoro({ minutes: 10, activeMs }) })).plan.steps.length
    expect(await steps(0)).toBe(9)
    expect(await steps(8 * 60_000)).toBe(6) // two minutes left, at 20 seconds a card
    expect(await steps(10 * 60_000)).toBe(0)
  })

  it('drops one left over from another day and starts fresh; an earned one is saved', async () => {
    const id = await known('harbor')
    await known('meander') // still waiting, so the block was not finished
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 60_000)
    const tomorrow = addDays(now, 1)
    expect(await settlePomodoro(at(30))).toBe('open')
    expect(await settlePomodoro(tomorrow)).toBe('dropped')
    expect(await db.reviews.count()).toBe(0)
    expect(await settlePomodoro(tomorrow)).toBe('none')

    const q = await startPomodoro(15, now)
    await stageAnswer(q.id, (await db.cards.get(`${id}:see`))!, answer(), 15 * 60_000)
    const next = await startPomodoro(10, tomorrow) // starting again settles the old one first
    expect(next.id).not.toBe(q.id)
    expect(next).toMatchObject({ minutes: 10, activeMs: 0, ops: [] })
    expect(await db.reviews.count()).toBe(1)
  })

  it('does not say an empty one was lost', async () => {
    await startPomodoro(15, now)
    expect(await settlePomodoro(addDays(now, 1))).toBe('none')
    expect(await getPomodoro()).toBeNull()
    // Time ran out on the first card, with nothing answered: nothing to save either.
    const p = await startPomodoro(15, now)
    await saveClock(p.id, 15 * 60_000)
    expect(await settlePomodoro(now)).toBe('none')
    expect(await getPomodoro()).toBeNull()
  })

  it('gives the full time when nothing was done in the one left open', async () => {
    const p = await startPomodoro(15, now)
    await saveClock(p.id, 4 * 60_000)
    expect(await startPomodoro(10, at(60))).toEqual({ ...p, startedAt: at(60), minutes: 10, activeMs: 0 })
    expect(await getPomodoro()).toMatchObject({ minutes: 10, activeMs: 0 })
  })

  it('saves once when finished twice at the same moment', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    const results = await Promise.all([finishPomodoro(p.id, now), finishPomodoro(p.id, now), finishPomodoro(p.id, now)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await db.reviews.count()).toBe(1)
    expect((await db.cards.get(`${id}:see`))!.reps).toBe(1)
  })

  it('keeps every answer staged at the same moment, and starts only one pomodoro', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => known(`word${i}`)))
    const started = await Promise.all([startPomodoro(15, now), startPomodoro(15, now)])
    expect(started[0].id).toBe(started[1].id)
    await Promise.all(ids.map(async id => stageAnswer(started[0].id, (await db.cards.get(`${id}:see`))!, answer(), 1)))
    expect((await getPomodoro())!.ops).toHaveLength(8)
  })

  it('skips a word removed meanwhile and keeps the rest', async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    const p = await startPomodoro(15, now)
    for (const id of [a, b]) await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    await deleteWord(a)
    const done = await finishPomodoro(p.id, now)
    expect((await db.reviews.toArray()).map(r => r.wordId)).toEqual([b])
    expect(tally(done!.pomodoro.ops)).toEqual({ answers: 1, newWords: 0 }) // the last screen counts what was saved
    expect(await db.words.get(a)).toBeUndefined()
    expect(await db.cards.where('wordId').equals(a).count()).toBe(0)
  })

  it('keeps a change to the word that arrived from another device meanwhile', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    await updateWord(id, { metIn: 'library book' })
    await finishPomodoro(p.id, at(20))
    expect(await db.words.get(id)).toMatchObject({ metIn: 'library book', updatedAt: at(20) })
  })

  it('keeps a later answer from another device, and still saves the rest', async () => {
    const [a, b] = [await known('harbor'), await known('meander')]
    const p = await startPomodoro(15, now)
    for (const id of [a, b]) await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer({ now: at(2) }), 1)
    // Meanwhile the same card was answered on a laptop at a later time, and synced here.
    const newer = applyReview(await getScheduler(), (await db.cards.get(`${a}:see`))!, 4, at(10))
    await db.cards.put(newer)
    expect((await buildTodayPlan(at(12), { pomodoro: await getPomodoro() })).plan.steps).toEqual([])
    expect(await finishPomodoro(p.id, at(15))).not.toBeNull()
    expect(await db.cards.get(`${a}:see`)).toEqual(newer)
    expect((await db.cards.get(`${b}:see`))!.reps).toBe(1)
    expect(await db.reviews.count()).toBe(2) // both answers stay in the history
  })

  it('does not undo a word met on another device meanwhile', async () => {
    const id = await addWord({ ...blankDraft('lantern', DEFAULT_SETTINGS), definition: 'x' })
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'meet', wordId: id, checkDir: 'see', own: '', at: at(5) }, 1)
    await updateWord(id, { introducedAt: at(1), mySentence: 'The lantern was bright.' })
    const reviewed = applyReview(await getScheduler(), (await db.cards.get(`${id}:see`))!, 3, at(3))
    await db.cards.put(reviewed)
    await finishPomodoro(p.id, at(15))
    expect(await db.words.get(id)).toMatchObject({ introducedAt: at(1), mySentence: 'The lantern was bright.' })
    expect((await db.cards.get(`${id}:see`))!.dueAt).toEqual(reviewed.dueAt)
  })

  it('ends only its own pomodoro, not one started later in another window', async () => {
    const id = await known('harbor')
    const old = await startPomodoro(15, now)
    await dropPomodoro(old.id)
    const other = await startPomodoro(15, now)
    await stageAnswer(other.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    expect(await finishPomodoro(old.id, now)).toBeNull()
    await dropPomodoro(old.id)
    expect((await getPomodoro())!.id).toBe(other.id)
    expect(await db.reviews.count()).toBe(0)
  })

  it('still asks the first check of a word met before the app was closed, as its check', async () => {
    const id = await addWord({ ...blankDraft('lantern', DEFAULT_SETTINGS), definition: 'x' })
    const old = await known('harbor')
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'meet', wordId: id, checkDir: 'see', own: '', at: now }, 1)
    const { plan } = await buildTodayPlan(at(1), { pomodoro: await getPomodoro() })
    expect(plan.steps).toContainEqual({ kind: 'review', wordId: id, cardId: `${id}:see`, direction: 'see', check: true })
    expect(wrapUpSteps(plan.steps, 0).map(s => s.wordId)).toEqual([id]) // time is up: the check stays, the review waits
    expect(plan.steps.map(s => s.wordId)).toContain(old)
  })

  it('refuses an answer for a pomodoro that has ended, so it cannot vanish unseen', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    await dropPomodoro(p.id)
    await expect(stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)).rejects.toThrow('no longer running')
    await saveClock(p.id, 99) // the clock's last save after leaving brings nothing back
    expect(await getPomodoro()).toBeNull()
  })

  it('keeps everything staged when saving fails', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    const fail = () => { throw new Error('disk full') }
    db.reviews.hook('creating', fail)
    await expect(finishPomodoro(p.id, now)).rejects.toThrow()
    db.reviews.hook('creating').unsubscribe(fail)
    expect((await db.cards.get(`${id}:see`))!.reps).toBe(0)
    expect((await getPomodoro())!.ops).toHaveLength(1)
    expect(await finishPomodoro(p.id, now)).not.toBeNull()
  })

  it('is not part of a backup, and restoring one drops it', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    const backup = await exportData()
    expect(JSON.parse(backup).reviews).toEqual([])
    await importData(backup)
    expect(await getPomodoro()).toBeNull()
  })

  it('sums up what was saved for the last screen', async () => {
    const id = await known('harbor')
    const p = await startPomodoro(15, now)
    const card = (await db.cards.get(`${id}:see`))!
    const missed = await stageAnswer(p.id, card, answer({ grade: 1, correct: false }), 1)
    await stageAnswer(p.id, missed, answer({ graded: false }), 2)
    const done = (await finishPomodoro(p.id, now))!
    expect(practiceSummary(done.pomodoro.ops, done.cards)).toEqual([{ wordId: id, kind: 'see', grade: 1, correct: false, dueAt: missed.dueAt }])
  })

  it('saves a long pomodoro quickly', async () => {
    const ids: string[] = []
    for (let i = 0; i < 100; i++) ids.push(await known(`word${i}`))
    const p = await startPomodoro(25, now)
    for (const id of ids) await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, answer(), 1)
    const t = performance.now()
    await finishPomodoro(p.id, now)
    expect(performance.now() - t).toBeLessThan(500)
    expect(await db.reviews.count()).toBe(100)
  })
})

describe('a new app version', () => {
  it('waits until practice is closed before it reloads the page', () => {
    let reloads = 0
    const reload = () => { reloads++ }
    needReload(reload)
    expect(reloads).toBe(1)
    setPracticing(true)
    needReload(reload)
    needReload(reload)
    expect(reloads).toBe(1)
    setPracticing(false)
    expect(reloads).toBe(2)
    setPracticing(false)
    expect(reloads).toBe(2)
  })
})
