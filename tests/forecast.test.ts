import { describe, expect, it } from 'vitest'
import { allMetText, FORECAST_CHECKPOINTS, forecastGarden, forecastInput, forecastKey, forecastOrNull, masteredWhenText, type Forecast, type ForecastInput } from '../src/lib/forecast'
import { forecastRunner, type ForecastJob } from '../src/useForecast'
import { applyReview, getScheduler, newFsrsCard, type Scheduler } from '../src/lib/fsrs'
import { meetingDue } from '../src/lib/session'
import { DEFAULT_SETTINGS, DIRECTIONS, type CardRec, type Direction, type Settings, type Word } from '../src/lib/types'
import { addDays, cardIdFor, DAY } from '../src/lib/util'

const now = new Date('2026-12-02T16:00:00')
const always = { right: () => 0, wrong: () => 0.999999 }

function word(id: string, opts: Partial<Word> = {}): Word {
  return {
    id, word: id, pos: 'noun', definition: `meaning of ${id}`, originalDefinition: '', examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: [id], stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: 'Parent', status: 'active', mySentence: '', hook: '',
    sourceUrl: '', createdAt: new Date(now.getTime() - DAY), updatedAt: new Date(now.getTime() - DAY), ...opts,
  }
}

/** A word not met yet: three new cards, as addWord makes them. */
function seed(s: Scheduler, id: string, createdAt = new Date(now.getTime() - DAY)): { word: Word; cards: CardRec[] } {
  const cards = DIRECTIONS.map(d => ({ id: cardIdFor(id, d), wordId: id, direction: d, fsrs: newFsrsCard(s, cardIdFor(id, d), createdAt), dueAt: createdAt, strengthDays: 0, reps: 0, lapses: 0 }))
  return { word: word(id, { createdAt }), cards }
}

/** A card answered right until it is at least `days` strong, moved in time so it was last reviewed yesterday. */
function grown(s: Scheduler, id: string, d: Direction, days: number): CardRec {
  let t = new Date('2024-01-01T16:00:00')
  let c: CardRec = { id: cardIdFor(id, d), wordId: id, direction: d, fsrs: newFsrsCard(s, cardIdFor(id, d), t), dueAt: t, strengthDays: 0, reps: 0, lapses: 0 }
  while (c.strengthDays < days) {
    c = applyReview(s, c, 3, t)
    t = c.dueAt
  }
  const shift = now.getTime() - DAY - (c.fsrs.lastReviewAt as Date).getTime()
  const move = (x: Date) => new Date(x.getTime() + shift)
  return { ...c, dueAt: move(c.dueAt), fsrs: { ...c.fsrs, dueAt: move(c.fsrs.dueAt), lastReviewAt: move(c.fsrs.lastReviewAt as Date) } }
}
/** The same card, moved in time so it is due now. */
function dueNow(c: CardRec): CardRec {
  const shift = now.getTime() - DAY / 24 - c.dueAt.getTime()
  const move = (x: Date) => new Date(x.getTime() + shift)
  return { ...c, dueAt: move(c.dueAt), fsrs: { ...c.fsrs, dueAt: move(c.fsrs.dueAt), lastReviewAt: move(c.fsrs.lastReviewAt as Date) } }
}
function masteredWord(s: Scheduler, id: string): { word: Word; cards: CardRec[] } {
  return { word: word(id, { introducedAt: new Date('2024-01-01T16:00:00') }), cards: DIRECTIONS.map(d => grown(s, id, d, 150)) }
}

function garden(parts: { word: Word; cards: CardRec[] }[], over: Partial<ForecastInput> = {}): ForecastInput {
  return { now, words: parts.map(p => p.word), cards: parts.flatMap(p => p.cards), settings: DEFAULT_SETTINGS, reviewedToday: [], introducedToday: 0, ...over }
}
const settingsWith = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...over })

describe('shared steps the forecast replays', () => {
  it("meets a word like practice does: the first-check card now, the others from tomorrow", () => {
    expect(meetingDue('see', 'see', now)).toEqual(now)
    expect(meetingDue('hear', 'see', now)).toEqual(new Date('2026-12-03T00:00:00'))
  })

  it('reschedules a card without changing the one it was given', async () => {
    const s = await getScheduler(0.9)
    const before = seed(s, 'w').cards[0]
    const copy = structuredClone(before)
    const after = applyReview(s, before, 3, now)
    expect(before).toEqual(copy)
    expect(after.reps).toBe(1)
    expect(after.strengthDays).toBeGreaterThan(0)
    expect(after.dueAt.getTime()).toBeGreaterThan(now.getTime())
  })
})

describe('forecastGarden', () => {
  it('has nothing to say about a garden without active words', async () => {
    const s = await getScheduler(0.9)
    const paused = seed(s, 'p')
    paused.word.status = 'paused'
    expect(forecastGarden(garden([paused]), s)).toBeNull()
  })

  it('says when every word will have been met, at the new-words-a-day pace', async () => {
    const s = await getScheduler(0.9)
    const six = Array.from({ length: 6 }, (_, i) => seed(s, `w${i}`, new Date(now.getTime() - DAY + i * 1000)))
    const two = settingsWith({ newPerDay: 2 })
    expect(forecastGarden(garden(six, { settings: two }), s, { runs: 3 })!.allMet).toBe(2)
    // Two met today already: the rest start tomorrow.
    expect(forecastGarden(garden(six, { settings: two, introducedToday: 2 }), s, { runs: 3 })!.allMet).toBe(3)
    expect(forecastGarden(garden(six, { settings: settingsWith({ newPerDay: 0 }) }), s, { runs: 3 })!.allMet).toBeNull()
  })

  it("plays each day's whole goal, however long a pomodoro is; the review limit slows new words down", async () => {
    const s = await getScheduler(0.9)
    const parts = [
      ...Array.from({ length: 40 }, (_, i) => ({ word: word(`g${i}`, { introducedAt: new Date('2026-11-01') }), cards: DIRECTIONS.map(d => dueNow(grown(s, `g${i}`, d, 3))) })),
      ...Array.from({ length: 40 }, (_, i) => seed(s, `s${i}`, new Date(now.getTime() - DAY + i * 1000))),
    ]
    const play = (over: Partial<Settings>) => forecastGarden(garden(parts, { settings: settingsWith(over) }), s, { runs: 3 })!
    expect(play({ sessionMinutes: 10 })).toEqual(play({ sessionMinutes: 25 }))
    expect(play({ reviewLimit: 150 }).allMet).toBe(4) // 8 a day from today
    expect(play({ reviewLimit: 20 }).allMet).toBeGreaterThan(4)
  })

  it('reports a garden where every word is met as met today', async () => {
    const s = await getScheduler(0.9)
    expect(forecastGarden(garden([masteredWord(s, 'a')]), s, { runs: 2 })!.allMet).toBe(0)
  })

  it('gives a word answered right every time a Mastered date within months; a word always missed never gets one', async () => {
    const s = await getScheduler(0.9)
    const right = forecastGarden(garden([seed(s, 'w')]), s, { runs: 2, random: always.right })!
    expect(right.wordDays.w).toBeGreaterThanOrEqual(30)
    expect(right.wordDays.w).toBeLessThanOrEqual(150)
    expect(right.mastered.at(-1)!.share).toBe(1)

    const wrong = forecastGarden(garden([seed(s, 'w')]), s, { runs: 2, random: always.wrong })!
    expect(wrong.wordDays.w).toBeNull()
    expect(wrong.mastered.every(m => m.share === 0)).toBe(true)
  })

  it('counts words Mastered now toward the share without giving them a date', async () => {
    const s = await getScheduler(0.9)
    const f = forecastGarden(garden([masteredWord(s, 'm'), seed(s, 'n')]), s, { runs: 2, random: always.wrong })!
    expect(f.mastered[0]).toEqual({ day: FORECAST_CHECKPOINTS[0], share: 0.5 })
    expect('m' in f.wordDays).toBe(false)
    expect(f.wordDays.n).toBeNull()
  })

  it('does not hold a word back for a direction that is turned off', async () => {
    const s = await getScheduler(0.9)
    const all = forecastGarden(garden([seed(s, 'w')]), s, { runs: 2, random: always.right })!.wordDays.w!
    const seeOnly = forecastGarden(garden([seed(s, 'w')], { settings: settingsWith({ directions: { see: true, hear: false, recall: false, use: false } }) }), s, { runs: 2, random: always.right })!.wordDays.w!
    expect(seeOnly).toBeLessThanOrEqual(all)
  })

  it('with Use it on, a known word is Mastered only once its sentences are strong too', async () => {
    const s = await getScheduler(0.9)
    const known = (): { word: Word; cards: CardRec[] } => ({
      word: word('k', { introducedAt: new Date('2024-01-01T16:00:00') }),
      cards: [...(['hear', 'see', 'recall'] as Direction[]).map(d => grown(s, 'k', d, 150)),
        { id: cardIdFor('k', 'use'), wordId: 'k', direction: 'use', fsrs: newFsrsCard(s, cardIdFor('k', 'use'), now), dueAt: new Date(now.getTime() - DAY), strengthDays: 0, reps: 0, lapses: 0 }],
    })
    const useOff = forecastGarden(garden([known()]), s, { runs: 2, random: always.right })!
    expect('k' in useOff.wordDays).toBe(false) // Mastered already
    const useOn = forecastGarden(garden([known()], { settings: settingsWith({ directions: { hear: true, see: true, recall: true, use: true } }) }), s, { runs: 2, random: always.right })!
    expect(useOn.wordDays.k).toBeGreaterThanOrEqual(30)
    expect(useOn.mastered.at(-1)!.share).toBe(1)
  })

  it('leaves the garden it is given unchanged and gives the same answer each time', async () => {
    const s = await getScheduler(0.9)
    const input = garden([seed(s, 'a'), seed(s, 'b'), masteredWord(s, 'c')])
    const copy = structuredClone(input)
    const first = forecastGarden(input, s, { runs: 4 })
    expect(input).toEqual(copy)
    expect(forecastGarden(input, s, { runs: 4 })).toEqual(first)
  })

  it('meets the last words in today\'s practice: met today, not met already', async () => {
    const s = await getScheduler(0.9)
    const f = forecastGarden(garden([seed(s, 'a'), seed(s, 'b')]), s, { runs: 1 })!
    expect(f.allMet).toBe(0)
    expect(f.unmet).toBe(2)
    expect(allMetText(f, now, 8)).toBe("Every word is met in today's practice.")
  })

  it('leaves a word practiced today until tomorrow, like the planner', async () => {
    const s = await getScheduler(0.9)
    const seeOnly = settingsWith({ directions: { see: true, hear: false, recall: false, use: false } })
    const strong = { word: word('t', { introducedAt: new Date('2026-01-01') }), cards: [dueNow(grown(s, 't', 'see', 60))] }
    expect(forecastGarden(garden([strong], { settings: seeOnly }), s, { runs: 1, random: always.right })!.wordDays.t).toBe(0)
    expect(forecastGarden(garden([strong], { settings: seeOnly, reviewedToday: ['t'] }), s, { runs: 1, random: always.right })!.wordDays.t).toBe(1)
  })

  it('skips a card that is missing instead of failing', async () => {
    const s = await getScheduler(0.9)
    const broken = seed(s, 'b')
    expect(forecastGarden(garden([{ word: broken.word, cards: broken.cards.filter(c => c.direction !== 'see') }]), s, { runs: 1 })).not.toBeNull()
  })

  it('answers null instead of failing, so the page never waits for ever', async () => {
    const s = await getScheduler(0.9)
    expect(await forecastOrNull({ ...garden([seed(s, 'a')]), settings: undefined as never })).toBeNull()
    expect(await forecastOrNull(garden([seed(s, 'a')]), { runs: 1 })).not.toBeNull()
  })

  it('forecasts a 300-word garden quickly enough to run whenever the garden changes', async () => {
    const s = await getScheduler(0.9)
    const parts = [
      ...Array.from({ length: 100 }, (_, i) => masteredWord(s, `m${i}`)),
      ...Array.from({ length: 100 }, (_, i) => ({ word: word(`g${i}`, { introducedAt: new Date('2026-11-01') }), cards: DIRECTIONS.map(d => grown(s, `g${i}`, d, 10)) })),
      ...Array.from({ length: 100 }, (_, i) => seed(s, `s${i}`, new Date(now.getTime() - DAY + i * 1000))),
    ]
    const t0 = performance.now()
    const f = forecastGarden(garden(parts, { settings: settingsWith({ newPerDay: 15, reviewLimit: 150 }) }), s)!
    const ms = performance.now() - t0
    expect(f.allMet).not.toBeNull()
    expect(ms).toBeLessThan(6000)
  }, 20_000)
})

describe('using the forecast', () => {
  it('builds the input from what the screens already have', async () => {
    const s = await getScheduler(0.9)
    const met = seed(s, 'met')
    met.word.introducedAt = new Date('2026-12-02T09:00:00')
    const old = masteredWord(s, 'old')
    const paused = seed(s, 'paused')
    paused.word.status = 'paused'
    const input = forecastInput([met.word, old.word, paused.word], [...met.cards, ...old.cards, ...paused.cards], DEFAULT_SETTINGS, now, new Set(['met']))
    expect(input.words.map(w => w.id)).toEqual(['met', 'old'])
    expect(input.cards.every(c => c.wordId !== 'paused')).toBe(true)
    expect(input.introducedToday).toBe(1)
    paused.word.introducedAt = new Date('2026-12-02T10:00:00')
    expect(forecastInput([met.word, old.word, paused.word], [], DEFAULT_SETTINGS, now, new Set()).introducedToday).toBe(2)
    expect(input.reviewedToday).toEqual(['met'])
  })

  it('works out the forecast again when the garden, the settings or the day change, not as the clock moves', async () => {
    const s = await getScheduler(0.9)
    const g = garden([seed(s, 'a'), masteredWord(s, 'b')])
    const key = forecastKey(g)
    expect(forecastKey({ ...g, now: new Date('2026-12-02T21:00:00') })).toBe(key)
    expect(forecastKey({ ...g, now: addDays(now, 1) })).not.toBe(key)
    expect(forecastKey({ ...g, settings: settingsWith({ newPerDay: 9 }) })).not.toBe(key)
    expect(forecastKey({ ...g, settings: settingsWith({ reviewLimit: 40 }) })).not.toBe(key)
    expect(forecastKey({ ...g, settings: settingsWith({ sessionMinutes: 25 }) })).toBe(key) // the goal does not depend on it
    expect(forecastKey({ ...g, settings: settingsWith({ directions: { see: true, hear: false, recall: true, use: false } }) })).not.toBe(key)
    const reviewed = applyReview(s, g.cards[0], 3, now)
    expect(forecastKey({ ...g, cards: [reviewed, ...g.cards.slice(1)] })).not.toBe(key)
    expect(forecastKey({ ...g, words: g.words.slice(1) })).not.toBe(key)
    expect(forecastKey({ ...g, settings: settingsWith({ targetRecall: 0.85 }) })).not.toBe(key)
    expect(forecastKey({ ...g, words: g.words.slice().reverse(), cards: g.cards.slice().reverse() })).toBe(key)
  })

  it('says when every word will have been met', () => {
    expect(allMetText({ allMet: 0, unmet: 0 }, now, 8)).toBe('Every word has been met.')
    expect(allMetText({ allMet: 0, unmet: 3 }, now, 8)).toBe("Every word is met in today's practice.")
    expect(allMetText({ allMet: 20, unmet: 30 }, now, 8)).toBe('Every word met by Dec 22.')
    expect(allMetText({ allMet: 40, unmet: 30 }, now, 8)).toBe('Every word met by Jan 11, 2027.')
    expect(allMetText({ allMet: null, unmet: 3 }, now, 0)).toBe('New words are set to 0 a day, so some words wait to be met.')
    expect(allMetText({ allMet: null, unmet: 999 }, now, 8)).toBe('Not every word is met within a year at this pace.')
  })

  it('says when a word is likely to be Mastered', () => {
    expect(masteredWhenText(undefined, now)).toBe('')
    expect(masteredWhenText(null, now)).toBe('Likely Mastered: more than a year away')
    expect(masteredWhenText(0, now)).toBe("Likely Mastered in today's practice")
    expect(masteredWhenText(1, now)).toBe('Likely Mastered tomorrow')
    expect(masteredWhenText(40, now)).toBe('Likely Mastered in 40 days')
    expect(masteredWhenText(120, now)).toBe('Likely Mastered in about 4 months')
  })
})

describe('running one forecast at a time', () => {
  const result: Forecast = { allMet: 0, unmet: 0, mastered: [], wordDays: {} }
  function fakeSpawn() {
    const jobs: { input: ForecastInput; stopped: boolean; finish: (f: Forecast | null) => void }[] = []
    const spawn = (input: ForecastInput): ForecastJob => {
      let finish: (f: Forecast | null) => void = () => {}
      const job = { input, stopped: false, finish: (f: Forecast | null) => finish(f) }
      jobs.push(job)
      return { result: new Promise(r => { finish = r }), stop: () => { job.stopped = true; finish(null) } }
    }
    return { jobs, spawn }
  }
  const input = {} as ForecastInput

  it('works out a garden once and shares the answer', async () => {
    const { jobs, spawn } = fakeSpawn()
    const run = forecastRunner(spawn)
    const a = run.request('k1', input)
    const b = run.request('k1', input)
    expect(jobs).toHaveLength(1)
    expect(run.has('k1')).toBe(true)
    jobs[0].finish(result)
    expect(await a).toBe(result)
    expect(await b).toBe(result)
  })

  it('stops the work for a garden that has changed', async () => {
    const { jobs, spawn } = fakeSpawn()
    const run = forecastRunner(spawn)
    const old = run.request('k1', input)
    void run.request('k2', input)
    expect(jobs[0].stopped).toBe(true)
    expect(await old).toBeNull()
    expect(run.has('k2')).toBe(true)
  })

  it('asks again after a forecast that failed', async () => {
    const { jobs, spawn } = fakeSpawn()
    const run = forecastRunner(spawn)
    const first = run.request('k1', input)
    jobs[0].finish(null)
    await first
    expect(run.has('k1')).toBe(false)
    void run.request('k1', input)
    expect(jobs).toHaveLength(2)
  })
})
