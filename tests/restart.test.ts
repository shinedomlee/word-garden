import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { needReload, setPracticing } from '../src/appUpdate'
import { canReturnToPractice, db, getPomodoro, getRestarts, recordRestart, saveClock, stageOp, startPomodoro } from '../src/lib/db'
import {
  BEAT_MS, MAX_RESUMES, noteError, noteReload, noteResume, practiceBeat, RESUME_HISTORY_MS, RESUME_WITHIN_MS, restartText, takeRestart, type Memory,
  type Restart,
} from '../src/lib/restart'
import { addDays } from '../src/lib/util'

/** A stand-in for sessionStorage. broken: like a browser that refuses to store anything. */
class Fake implements Memory {
  items = new Map<string, string>()
  constructor(private broken = false) {}
  getItem(k: string) { if (this.broken) throw new Error('no storage'); return this.items.get(k) ?? null }
  setItem(k: string, v: string) { if (this.broken) throw new Error('no storage'); this.items.set(k, v) }
  removeItem(k: string) { if (this.broken) throw new Error('no storage'); this.items.delete(k) }
}
const T = 1_000_000_000_000
const s = (n: number) => n * 1000

describe('noticing that the page was reloaded in the middle of practice', () => {
  it('has nothing to say on a normal start', () => {
    expect(takeRestart(new Fake(), T)).toEqual({ mayResume: false, restart: null })
  })

  it('may go back to practice when the page was alive in it a moment ago', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    expect(takeRestart(m, T + s(10))).toEqual({ mayResume: true, restart: { at: T, cause: 'unknown' } })
  })

  it('does not, when practice was left, finished or stopped', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    practiceBeat(m, T + s(5), false)
    expect(takeRestart(m, T + s(8))).toEqual({ mayResume: false, restart: null })
  })

  it('does not, when the app was left alone for a while (the iPad was locked, then reopened)', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    expect(takeRestart(m, T + RESUME_WITHIN_MS + 1)).toEqual({ mayResume: false, restart: null })
    practiceBeat(m, T, true)
    expect(takeRestart(m, T + RESUME_WITHIN_MS).mayResume).toBe(true)
  })

  it('reads a start only once, and leaves nothing behind: a start that shows no card must not look like practice later', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    takeRestart(m, T + s(3))
    expect(m.items.has('wg:alive')).toBe(false)
    expect(takeRestart(m, T + s(5))).toEqual({ mayResume: false, restart: null })
  })

  it('does not trust a clock that went back', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    expect(takeRestart(m, T - s(30))).toEqual({ mayResume: false, restart: null })
  })

  it('names a new version of the app as the cause', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    noteReload(m, T + s(1))
    expect(takeRestart(m, T + s(2)).restart).toEqual({ at: T, cause: 'update' })
  })

  it('names an error as the cause, with its message cut short', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    noteError(m, T + s(1), 'x'.repeat(500))
    const r = takeRestart(m, T + s(2)).restart!
    expect(r.cause).toBe('error')
    expect(r.detail).toBe('x'.repeat(160))
  })

  it('copes with an error that has no message', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    expect(() => noteError(m, T + s(1), undefined as unknown as string)).not.toThrow()
    expect(takeRestart(m, T + s(2)).restart?.cause).toBe('error')
  })

  it('ignores an old note: only the restart that follows it counts', () => {
    const m = new Fake()
    noteError(m, T, 'old')
    practiceBeat(m, T + RESUME_WITHIN_MS * 3, true)
    expect(takeRestart(m, T + RESUME_WITHIN_MS * 3 + s(5)).restart?.cause).toBe('unknown')
  })

  it('forgets the note once it was used', () => {
    const m = new Fake()
    practiceBeat(m, T, true)
    noteReload(m, T + s(1))
    takeRestart(m, T + s(2))
    practiceBeat(m, T + s(3), true)
    expect(takeRestart(m, T + s(4)).restart?.cause).toBe('unknown')
  })

  describe('a page that keeps restarting', () => {
    /** One cycle: practice is on screen, the page dies, it starts again and goes back into practice. */
    const cycle = (m: Memory, at: number) => {
      practiceBeat(m, at, true)
      const start = takeRestart(m, at + s(10))
      if (start.mayResume) noteResume(m, at + s(10))
      return start.mayResume
    }

    it('is taken back a few times, then left on Today', () => {
      const m = new Fake()
      const taken = Array.from({ length: MAX_RESUMES + 2 }, (_, i) => cycle(m, T + i * s(60)))
      expect(taken).toEqual([...Array(MAX_RESUMES).fill(true), false, false])
    })

    it('is stopped even when each return holds for longer than a minute', () => {
      const m = new Fake()
      const taken = Array.from({ length: MAX_RESUMES + 1 }, (_, i) => cycle(m, T + i * s(90)))
      expect(taken.at(-1)).toBe(false)
    })

    it('is taken back again once the ten minutes have passed', () => {
      const m = new Fake()
      for (let i = 0; i < MAX_RESUMES; i++) cycle(m, T + i * s(20))
      expect(cycle(m, T + MAX_RESUMES * s(20))).toBe(false)
      expect(cycle(m, T + RESUME_HISTORY_MS + s(200))).toBe(true)
    })

    it('still names the cause of a restart that was not taken back', () => {
      const m = new Fake()
      for (let i = 0; i < MAX_RESUMES; i++) cycle(m, T + i * s(20))
      practiceBeat(m, T + s(500), true)
      noteReload(m, T + s(501))
      const r = takeRestart(m, T + s(502))
      expect(r.mayResume).toBe(false)
      expect(r.restart?.cause).toBe('update')
    })

    it('does not mind a damaged list of earlier returns', () => {
      const m = new Fake()
      for (const junk of ['', '{', 'null', '{"a":1}', '["x", null]']) {
        m.setItem('wg:resumes', junk)
        practiceBeat(m, T, true)
        expect(takeRestart(m, T + s(5)).mayResume).toBe(true)
      }
    })
  })

  describe('a browser that cannot store anything, or stores rubbish', () => {
    it('never throws', () => {
      const m = new Fake(true)
      expect(() => { practiceBeat(m, T, true); noteReload(m, T); noteError(m, T, 'x'); noteResume(m, T) }).not.toThrow()
      expect(takeRestart(m, T + s(1))).toEqual({ mayResume: false, restart: null })
    })

    it('ignores damaged records', () => {
      for (const junk of ['', '{', 'null', '[]', '{"at":"x"}', '{"at":null}']) {
        const m = new Fake()
        m.setItem('wg:alive', junk)
        m.setItem('wg:note', junk)
        expect(takeRestart(m, T)).toEqual({ mayResume: false, restart: null })
      }
    })
  })
})

describe('the page reloading itself for a new version', () => {
  it('writes down that it did, before it reloads', () => {
    const m = new Fake()
    practiceBeat(m, Date.now(), true)
    let reloaded = false
    needReload(() => { reloaded = true }, m)
    expect(reloaded).toBe(true)
    expect(takeRestart(m, Date.now() + s(1)).restart?.cause).toBe('update')
  })

  it('writes it down when it finally reloads, not while it waits for practice to close', () => {
    const m = new Fake()
    setPracticing(true)
    needReload(() => undefined, m)
    expect(m.items.has('wg:note')).toBe(false)
    setPracticing(false)
    expect(m.items.has('wg:note')).toBe(true)
  })
})

describe('whether the pomodoro left open can be gone back to', () => {
  beforeEach(async () => { await db.kv.clear() })
  const now = new Date('2026-12-14T16:00:00')

  it('cannot when there is none', async () => {
    expect(await canReturnToPractice(now)).toBe(false)
  })

  it("can when it is today's and its time is not up", async () => {
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'sentence', wordId: 'w', text: 'x' }, 60_000)
    expect(await canReturnToPractice(now)).toBe(true)
  })

  it('cannot when its time is up: it is saved, not continued (a new pomodoro would hide that)', async () => {
    const p = await startPomodoro(15, now)
    await stageOp(p.id, { kind: 'sentence', wordId: 'w', text: 'x' }, 60_000)
    await saveClock(p.id, 15 * 60_000)
    expect(await canReturnToPractice(now)).toBe(false)
    // and asking changes nothing
    expect((await getPomodoro())?.id).toBe(p.id)
  })

  it('cannot when it is from another day', async () => {
    const p = await startPomodoro(15, addDays(now, -1))
    await stageOp(p.id, { kind: 'sentence', wordId: 'w', text: 'x' }, 60_000)
    expect(await canReturnToPractice(now)).toBe(false)
    expect((await getPomodoro())?.id).toBe(p.id)
  })
})

describe('the restarts kept for the parent to see', () => {
  beforeEach(async () => { await db.kv.clear() })
  const r = (i: number, over: Partial<Restart> = {}): Restart => ({ at: T + i * 1000, cause: 'unknown', ...over })

  it('starts empty', async () => {
    expect(await getRestarts()).toEqual([])
  })

  it('keeps them oldest first, the last twenty', async () => {
    for (let i = 0; i < 25; i++) await recordRestart(r(i))
    const kept = await getRestarts()
    expect(kept).toHaveLength(20)
    expect(kept[0]).toEqual(r(5))
    expect(kept[19]).toEqual(r(24))
  })

  it('loses none when several arrive at once', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => recordRestart(r(i))))
    expect(await getRestarts()).toHaveLength(10)
  })

  it('starts again from a damaged record', async () => {
    await db.kv.put({ key: 'restarts', value: 'junk' })
    await recordRestart(r(1))
    expect(await getRestarts()).toEqual([r(1)])
  })
})

describe('what Settings says about them', () => {
  const now = new Date('2026-12-14T20:00:00')
  const at = (iso: string) => new Date(iso).getTime()

  it('says nothing when there is nothing to say', () => {
    expect(restartText([], now)).toBe('')
  })

  it('counts the last seven days and names the last cause', () => {
    const list: Restart[] = [
      { at: at('2026-12-01T10:00:00'), cause: 'unknown' }, // too old
      { at: at('2026-12-12T19:42:00'), cause: 'unknown' },
      { at: at('2026-12-13T19:30:00'), cause: 'error', detail: 'Cannot read properties of undefined' },
    ]
    const text = restartText(list, now)
    expect(text).toMatch(/2 times/)
    expect(text).toMatch(/Sunday/)
    expect(text).toMatch(/error/)
    expect(text).toMatch(/Cannot read properties of undefined/)
  })

  it('says the cause is unknown when the browser gave none', () => {
    expect(restartText([{ at: at('2026-12-14T19:00:00'), cause: 'unknown' }], now)).toMatch(/1 time[^s]/)
    expect(restartText([{ at: at('2026-12-14T19:00:00'), cause: 'unknown' }], now)).toMatch(/browser or the iPad/)
  })

  it('names a new version of the app', () => {
    expect(restartText([{ at: at('2026-12-14T19:00:00'), cause: 'update' }], now)).toMatch(/new version/)
  })

  it('says nothing about restarts that are all older than a week', () => {
    expect(restartText([{ at: at('2026-12-01T19:00:00'), cause: 'unknown' }], now)).toBe('')
  })
})

describe('the beat interval', () => {
  it('is much shorter than the time the app waits for one', () => {
    expect(BEAT_MS * 4).toBeLessThan(RESUME_WITHIN_MS)
  })
})
