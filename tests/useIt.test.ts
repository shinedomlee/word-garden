import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { addMissingCards, db, exportData, getSettings, importData, mergeSettings, missingCards, saveDirections, saveSettings } from '../src/lib/db'
import { getScheduler, newFsrsCard } from '../src/lib/fsrs'
import { mergeCards } from '../src/lib/notionSync'
import { P, wordProperties } from '../src/lib/notionSchema'
import { dropUseSteps, FIRST_SENTENCES_PER_DAY, dayGoal, meetingDue, planSession, retryLimit, SECONDS, spreadFirstSentences, spreadUseCards, type PlanInput, type Step } from '../src/lib/session'
import { stageOf } from '../src/lib/stats'
import { DEFAULT_SETTINGS, DIRECTION_LABEL, DIRECTIONS, type CardRec, type Direction, type Settings, type Word } from '../src/lib/types'
import { dayKey, startOfDay } from '../src/lib/util'
import { gradeForVerdict } from '../src/lib/wordUse'

const now = new Date('2026-12-03T16:00:00')
const lastWeek = new Date('2026-11-26T10:00:00')
const allOn: Settings = { ...DEFAULT_SETTINGS, newPerDay: 0, directions: { hear: true, see: true, recall: true, use: true } }

function word(id: string, opts: Partial<Word> = {}): Word {
  return {
    id, word: id, pos: 'noun', definition: `meaning of ${id}`, originalDefinition: '', examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: [id], stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: 'Parent', status: 'active', mySentence: '', hook: '',
    sourceUrl: '', createdAt: new Date('2026-11-01T10:00:00'), updatedAt: new Date('2026-11-01T10:00:00'), ...opts,
  }
}
function card(wordId: string, direction: Direction, dueAt: Date, strengthDays = 5, reps = 1): CardRec {
  return { id: `${wordId}:${direction}`, wordId, direction, fsrs: {} as CardRec['fsrs'], dueAt, strengthDays, reps, lapses: 0 }
}
function input(over: Partial<PlanInput>): PlanInput {
  return { now, words: [], cards: [], reviewedToday: new Set(), introducedToday: 0, settings: allOn, recall: () => 0.8, ...over }
}

describe('Use it: a fourth direction', () => {
  it('is a direction of its own, off until the parent turns it on', () => {
    expect(DIRECTIONS).toEqual(['hear', 'see', 'recall', 'use'])
    expect(DIRECTION_LABEL.use).toBe('Use it')
    expect(DEFAULT_SETTINGS.directions.use).toBe(false)
    // Settings saved before Use it existed: it is off, the other directions keep their values.
    expect(mergeSettings({ directions: { hear: false, see: true, recall: true } }).directions).toEqual({ hear: false, see: true, recall: true, use: false })
  })

  it('starts the day after Chris meets the word, like Hear it and Recall it', () => {
    expect(meetingDue('use', 'see', now)).toEqual(new Date('2026-12-04T00:00:00'))
  })

  it('takes longer than other cards in the session plan', () => {
    const words = Array.from({ length: 20 }, (_, i) => word(`w${i}`, { introducedAt: lastWeek }))
    const cards = words.map(w => card(w.id, 'use', lastWeek))
    const plan = planSession(input({ words, cards, settings: { ...allOn, sessionMinutes: 5 } }))
    expect(SECONDS.use).toBe(60)
    expect(plan.steps).toHaveLength(5) // 5 minutes at a minute a sentence
  })

  it('when turned on, gives words met earlier their first sentence a few a day from today, the words met longest ago first', () => {
    const known = Array.from({ length: 7 }, (_, i) => word(`w${i}`, { introducedAt: new Date(lastWeek.getTime() - i * 86_400_000) }))
    const others = [
      word('yday', { introducedAt: new Date('2026-12-02T09:00:00') }), // met yesterday: its first sentence is today, as planned
      word('paused', { introducedAt: lastWeek, status: 'paused' }),
      word('started', { introducedAt: lastWeek }),
    ]
    const cards = [
      ...known.map(w => card(w.id, 'use', new Date('2026-11-27T00:00:00'), 0, 0)),
      card('yday', 'use', new Date('2026-12-03T00:00:00'), 0, 0),
      card('paused', 'use', lastWeek, 0, 0),
      card('started', 'use', lastWeek, 4, 2),
      card('w0', 'see', lastWeek),
    ]
    const moved = spreadFirstSentences([...known, ...others], cards, now)
    expect(FIRST_SENTENCES_PER_DAY).toBe(3)
    expect(Object.fromEntries(moved.map(c => [c.wordId, dayKey(c.dueAt)]))).toEqual({
      w6: '2026-12-03', w5: '2026-12-03', w4: '2026-12-03',
      w3: '2026-12-04', w2: '2026-12-04', w1: '2026-12-04',
      w0: '2026-12-05',
    })
    expect(moved.every(c => c.dueAt.getTime() === startOfDay(c.dueAt).getTime())).toBe(true)
  })

  it('asks a newly met word for its sentence on time, and the first sentences of a day only once however many sessions there are', () => {
    // Words met before Use it was on, spread: three today, the rest later.
    const known = Array.from({ length: 6 }, (_, i) => word(`w${i}`, { introducedAt: lastWeek }))
    const spread = known.map((w, i) => card(w.id, 'use', new Date(i < 3 ? '2026-12-03T00:00:00' : '2026-12-04T00:00:00'), 0, 0))
    // A word met yesterday after Use it was turned on: its first sentence is due today.
    const fresh = word('fresh', { introducedAt: new Date('2026-12-02T09:00:00') })
    const freshCards = [card('fresh', 'use', new Date('2026-12-03T00:00:00'), 0, 0), card('fresh', 'see', new Date('2026-12-05T00:00:00'))]
    const words = [...known, fresh]
    const cards = [...spread, ...freshCards]
    const useIn = (plan: ReturnType<typeof planSession>) => plan.steps.filter(s => s.kind === 'review' && s.direction === 'use').map(s => s.wordId).sort()
    expect(useIn(planSession(input({ words, cards })))).toEqual(['fresh', 'w0', 'w1', 'w2'])
    // A second session the same day: the morning's words wait for tomorrow, and nothing new starts.
    expect(useIn(planSession(input({ words, cards, reviewedToday: new Set(['fresh', 'w0', 'w1', 'w2']) })))).toEqual([])
  })

  it('waits for another day when the sentence checker is not ready', () => {
    const words = [word('a', { introducedAt: lastWeek }), word('b', { introducedAt: lastWeek })]
    const cards = [card('a', 'use', lastWeek), card('b', 'use', lastWeek), card('b', 'see', lastWeek)]
    const plan = planSession(input({ words, cards, settings: allOn, sentencesWait: true }))
    expect(plan.steps).toMatchObject([{ cardId: 'b:see' }]) // the word's other direction is asked instead
    expect(dayGoal(input({ words, cards, settings: allOn, sentencesWait: true })).waiting).toBe(1)
    expect(planSession(input({ words, cards, settings: allOn })).steps).toHaveLength(2)
  })

  it('gives one more try after a wrong sentence (each check costs a little); other cards keep three', () => {
    expect(retryLimit('use')).toBe(1)
    expect(retryLimit('recall')).toBe(3)
  })

  it('when the checker cannot answer, drops the rest of the session\'s Use-it steps and counts only cards not answered yet', () => {
    const u = (id: string, kind: 'review' | 'retry' = 'review'): Step =>
      kind === 'review' ? { kind, wordId: id, cardId: `${id}:use`, direction: 'use' } : { kind, wordId: id, cardId: `${id}:use`, direction: 'use', attempt: 1 }
    const see: Step = { kind: 'review', wordId: 's', cardId: 's:see', direction: 'see' }
    const meet: Step = { kind: 'meet', wordId: 'm' }
    const steps = [u('done'), u('a'), see, u('done', 'retry'), meet, u('b')]
    // The checker fails on 'a': it and 'b' wait; the retry of 'done' (already answered today) is dropped but does not wait.
    expect(dropUseSteps(steps, 1)).toEqual({ steps: [u('done'), u('a'), see, meet], waited: 2 })
    // It fails on a retry: that card was answered already, so only 'b' waits.
    expect(dropUseSteps(steps, 3)).toEqual({ steps: [u('done'), u('a'), see, u('done', 'retry'), meet], waited: 1 })
  })

  it('grades a right sentence written after seeing an example as Hard', () => {
    expect(gradeForVerdict('correct', 1)).toEqual({ grade: 2, correct: true })
    expect(gradeForVerdict('almost', 1)).toEqual({ grade: 2, correct: true })
    expect(gradeForVerdict('wrong', 1)).toEqual({ grade: 1, correct: false })
  })
})

describe('Use it and the word\'s stage', () => {
  const w = word('a', { introducedAt: lastWeek })
  const strong = (useCard: CardRec) => [card('a', 'hear', now, 120), card('a', 'see', now, 150), card('a', 'recall', now, 100), useCard]

  it('counts toward the stage when it is on', () => {
    expect(stageOf(w, strong(card('a', 'use', now, 10)), allOn)).toBe(2)
    expect(stageOf(w, strong(card('a', 'use', now, 95)), allOn)).toBe(4)
    expect(stageOf(w, strong(card('a', 'use', now, 10)), { ...allOn, directions: { ...allOn.directions, use: false } })).toBe(4)
  })

  it('does not pull a known word down before it is first asked, but keeps it from Mastered', () => {
    expect(stageOf(w, strong(card('a', 'use', now, 0, 0)), allOn)).toBe(3)
    expect(stageOf(w, [card('a', 'hear', now, 30), card('a', 'see', now, 40), card('a', 'recall', now, 25), card('a', 'use', now, 0, 0)], allOn)).toBe(3)
    expect(stageOf(w, [card('a', 'hear', now, 5), card('a', 'see', now, 8), card('a', 'recall', now, 4), card('a', 'use', now, 0, 0)], allOn)).toBe(2)
  })
})

describe('every word gets a Use-it card', () => {
  it('finds the cards a word is missing, without touching the ones it has', async () => {
    const s = await getScheduler(0.9)
    const met = word('met', { introducedAt: lastWeek })
    const seed = word('seed')
    const cards = [...['hear', 'see', 'recall'].map(d => card('met', d as Direction, lastWeek)), ...DIRECTIONS.map(d => card('seed', d, now, 0, 0))]
    const added = missingCards([met, seed], cards, s, now)
    expect(added.map(c => c.id)).toEqual(['met:use'])
    // Like meeting the word: from the day after it was met (a past day here; turning Use it on spreads those).
    expect(added[0]).toMatchObject({ wordId: 'met', direction: 'use', reps: 0, strengthDays: 0, dueAt: new Date('2026-11-27T00:00:00') })
  })

  it('starts a word met today on its sentence tomorrow, and gives no Use-it card to a word too long for the checker', async () => {
    const s = await getScheduler(0.9)
    const today = word('today', { introducedAt: new Date('2026-12-03T09:00:00') })
    const long = word('x'.repeat(61), { introducedAt: lastWeek })
    const added = missingCards([today, long], [], s, now)
    expect(added.find(c => c.id === 'today:use')!.dueAt).toEqual(new Date('2026-12-04T00:00:00'))
    expect(added.filter(c => c.wordId === long.id).map(c => c.direction)).toEqual(['hear', 'see', 'recall'])
  })

  it('adds them to words already in the garden, once', async () => {
    const s = await getScheduler(0.9)
    await db.words.clear()
    await db.cards.clear()
    await db.words.put(word('old', { introducedAt: lastWeek }))
    await db.cards.bulkPut(['hear', 'see', 'recall'].map(d => ({ ...card('old', d as Direction, lastWeek), fsrs: newFsrsCard(s, `old:${d}`, lastWeek) })))
    expect(await addMissingCards(now)).toBe(1)
    expect(await addMissingCards(now)).toBe(0)
    expect((await db.cards.get('old:use'))?.reps).toBe(0)
  })

  it('keeps this device\'s Use-it card when a Notion row from an older app has none', () => {
    const remote = [card('a', 'hear', now, 9, 3), card('a', 'see', now), card('a', 'recall', now)]
    const local = [card('a', 'hear', lastWeek, 2, 1), card('a', 'use', lastWeek, 12, 2)]
    const merged = mergeCards(remote, local)
    expect(merged.map(c => c.id).sort()).toEqual(['a:hear', 'a:recall', 'a:see', 'a:use'])
    expect(merged.find(c => c.direction === 'hear')!.reps).toBe(3)
    expect(merged.find(c => c.direction === 'use')!.strengthDays).toBe(12)
  })

  it('restoring a backup made before Use it adds the cards and keeps this device\'s choice', async () => {
    await saveSettings({ directions: { hear: true, see: true, recall: true, use: true } })
    const backup = JSON.parse(await exportData())
    backup.cards = backup.cards.filter((c: CardRec) => c.direction !== 'use')
    backup.settings.directions = { hear: true, see: true, recall: false }
    await saveSettings({ directions: { hear: true, see: true, recall: true, use: true } })
    await importData(JSON.stringify(backup))
    const settings = await getSettings()
    expect(settings.directions).toEqual({ hear: true, see: true, recall: false, use: true })
    // Use it is on here, so the restored words' first sentences are spread from today, not all due at once.
    expect((await db.cards.get('old:use'))!.dueAt.getTime()).toBeGreaterThanOrEqual(startOfDay(new Date()).getTime())
  })

  it('turning Use it on spreads the first sentences of words already met; turning it off or saving it again moves nothing', async () => {
    const s = await getScheduler(0.9)
    await db.words.clear()
    await db.cards.clear()
    await saveSettings({ directions: { hear: true, see: true, recall: true, use: false } })
    const known = Array.from({ length: 4 }, (_, i) => word(`k${i}`, { introducedAt: new Date(lastWeek.getTime() - i * 86_400_000) }))
    await db.words.bulkPut(known)
    await db.cards.bulkPut(known.map(w => ({ ...card(w.id, 'use', lastWeek, 0, 0), fsrs: newFsrsCard(s, `${w.id}:use`, lastWeek) })))
    const due = async () => Object.fromEntries((await db.cards.toArray()).map(c => [c.wordId, dayKey(c.dueAt)]))

    await saveDirections({ hear: true, see: true, recall: true, use: true }, now)
    expect((await getSettings()).directions.use).toBe(true)
    const spread = await due()
    expect(spread).toEqual({ k3: '2026-12-03', k2: '2026-12-03', k1: '2026-12-03', k0: '2026-12-04' })
    await saveDirections({ hear: true, see: false, recall: true, use: true }, new Date('2026-12-05T10:00:00'))
    await saveDirections({ hear: true, see: false, recall: true, use: false }, new Date('2026-12-05T10:00:00'))
    expect(await due()).toEqual(spread)
  })

  it('writes the Use it strength to its own Notion column', () => {
    const w = word('a', { introducedAt: lastWeek })
    const props = wordProperties(w, [card('a', 'see', now, 7), card('a', 'use', now, 12.4)], allOn) as Record<string, unknown>
    expect(P.use).toBe('Use it (days)')
    expect(props[P.use]).toEqual({ number: 12.4 })
  })
})

describe('Use it: its place in the day', () => {
  const overdue = new Date('2026-12-01T00:00:00')
  // Like the real thing: a card never asked has no memory yet, so its recall is 0.
  const plan = (words: Word[], cards: CardRec[], recall: (c: CardRec) => number, over: Partial<PlanInput> = {}) =>
    planSession(input({ words, cards, recall: c => (c.reps === 0 ? 0 : recall(c)), ...over }))
  const ids = (p: ReturnType<typeof planSession>) => p.steps.map(s => (s.kind === 'meet' ? `meet:${s.wordId}` : s.cardId))
  const met = (...names: string[]) => names.map(n => word(n, { introducedAt: lastWeek }))

  it('is a word\'s last choice: a first sentence waits while another direction of the word is due', () => {
    const cards = [card('a', 'use', overdue, 0, 0), card('a', 'hear', overdue)]
    expect(ids(plan(met('a'), cards, c => (c.id === 'a:hear' ? 0.6 : 0.8)))).toEqual(['a:hear'])
  })

  it('loses a tie with another direction that is just due', () => {
    const cards = [card('a', 'use', overdue, 0, 0), card('a', 'see', overdue)]
    expect(ids(plan(met('a'), cards, () => allOn.targetRecall))).toEqual(['a:see'])
  })

  it('is asked when it is the only card of the word that is due', () => {
    expect(ids(plan(met('a'), [card('a', 'use', overdue, 0, 0), card('a', 'hear', new Date('2026-12-09'))], () => 0.8))).toEqual(['a:use'])
  })

  it('is still asked first when it is a sentence already asked that Chris is forgetting', () => {
    const cards = [card('a', 'use', overdue, 5, 2), card('a', 'hear', overdue)]
    expect(ids(plan(met('a'), cards, c => (c.id === 'a:use' ? 0.4 : 0.7)))).toEqual(['a:use'])
  })

  it('does not take the time of words Chris is forgetting: a first sentence only gets what is left', () => {
    const cards = [card('a', 'use', overdue, 0, 0), card('b', 'see', overdue), card('c', 'see', overdue), card('d', 'see', overdue)]
    const recall = (c: CardRec) => ({ 'b:see': 0.5, 'c:see': 0.6, 'd:see': 0.7 })[c.id] ?? 0.8
    // One minute: three 20-second cards fill it. Before, the first sentence (a minute) took all of it.
    expect(ids(plan(met('a', 'b', 'c', 'd'), cards, recall, { settings: { ...allOn, sessionMinutes: 1 } }))).toEqual(['b:see', 'c:see', 'd:see'])
    // With room, it comes too.
    expect(ids(plan(met('a', 'b', 'c', 'd'), cards, recall, { settings: { ...allOn, sessionMinutes: 5 } }))).toContain('a:use')
  })

  it('is spread among the other cards, not bunched', () => {
    const users = met('u1', 'u2', 'u3', 'u4')
    const others = met('o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8')
    const cards = [...users.map(w => card(w.id, 'use', overdue, 0, 0)), ...others.map(w => card(w.id, 'see', overdue))]
    const order = plan([...users, ...others], cards, () => 0.8, { settings: { ...allOn, sessionMinutes: 30 } }).steps.map(s => s.kind !== 'meet' && s.direction === 'use')
    expect(order).toHaveLength(12)
    expect(order[0]).toBe(false)
    expect(order.filter(Boolean)).toHaveLength(4)
    expect(order.some((u, i) => u && order[i + 1])).toBe(false)
  })
})

describe('Use it: a whole day', () => {
  it('keeps sentences apart with new words, the time limit and other cards all in one plan', () => {
    const overdue = new Date('2026-12-01T00:00:00')
    const users = ['u1', 'u2', 'u3'].map(id => word(id, { introducedAt: lastWeek }))
    const others = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'].map(id => word(id, { introducedAt: lastWeek }))
    const seeds = ['n1', 'n2', 'n3'].map((id, i) => word(id, { createdAt: new Date(2026, 10, 20 + i) }))
    const cards = [...users.map(w => card(w.id, 'use', overdue, 0, 0)), ...others.map(w => card(w.id, 'see', overdue))]
    const plan = planSession(input({ words: [...users, ...others, ...seeds], cards, recall: c => (c.reps === 0 ? 0 : 0.7), settings: { ...allOn, newPerDay: 3, sessionMinutes: 12 } }))
    const isUse = plan.steps.map(s => s.kind !== 'meet' && s.direction === 'use')
    expect(isUse.filter(Boolean)).toHaveLength(3)
    expect(plan.steps.filter(s => s.kind === 'meet')).toHaveLength(3)
    expect(isUse[0]).toBe(false)
    expect(isUse.some((u, i) => u && isUse[i + 1])).toBe(false)
  })
})

describe('spreadUseCards', () => {
  const c = (id: string, d: Direction = 'see') => card(id, d, lastWeek)
  const names = (cs: CardRec[]) => cs.map(x => x.id)

  it('puts the Use-it cards evenly among the others, never first, each group keeping its order', () => {
    const others = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'].map(id => c(id))
    const users = ['u1', 'u2', 'u3'].map(id => c(id, 'use'))
    expect(names(spreadUseCards([...others, ...users]))).toEqual(['o1:see', 'u1:use', 'o2:see', 'o3:see', 'u2:use', 'o4:see', 'o5:see', 'u3:use', 'o6:see'])
  })

  it('leaves the order alone when there is nothing to mix', () => {
    const others = ['o1', 'o2'].map(id => c(id))
    const users = ['u1', 'u2'].map(id => c(id, 'use'))
    expect(names(spreadUseCards(others))).toEqual(['o1:see', 'o2:see'])
    expect(names(spreadUseCards(users))).toEqual(['u1:use', 'u2:use'])
    expect(spreadUseCards([])).toEqual([])
    expect(spreadUseCards(others)).not.toBe(others) // a copy, so the caller can take cards off it
  })

  it('keeps every card when there are few others', () => {
    const out = spreadUseCards([c('o1'), ...['u1', 'u2', 'u3'].map(id => c(id, 'use'))])
    expect(names(out)).toEqual(['o1:see', 'u1:use', 'u2:use', 'u3:use'])
  })
})
