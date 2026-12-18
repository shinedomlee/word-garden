import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { addWord, db, eraseEverything, exportData } from '../src/lib/db'
import { blankDraft } from '../src/lib/drafts'
import { LOCK_ROW_ID, lockProperties, parseLockRow, parseRow, type LockRow, type NotionPage } from '../src/lib/notionSchema'
import { planSync, runSync, setLink, type RowStore } from '../src/lib/notionSync'
import {
  afterTry, checkPassword, getLock, hashPassword, MAX_TRIES, nextLock, passwordProblem, removePassword, setPassword, verifyPassword, waitLeft, WAIT_MS,
  type LockCopy, type LockRecord,
} from '../src/lib/parentLock'
import { DEFAULT_SETTINGS } from '../src/lib/types'

/** Few rounds, so the tests are quick; the app uses many more. */
const ROUNDS = 10
const t0 = new Date('2026-12-12T10:00:00Z')
const at = (ms: number) => new Date(t0.getTime() + ms)
const LINK = { databaseId: 'db1', dataSourceId: 'ds1', title: 'Word Garden', url: '', workspaceId: 'w1' }

class FakeNotion implements RowStore {
  pages = new Map<string, NotionPage>()
  calls: string[] = []
  /** Runs after a listing was read and before it is returned: what happens while a sync is under way. */
  afterList: (() => Promise<void>) | null = null
  fail: string | null = null
  private n = 0
  private check(what: string) {
    this.calls.push(what)
    if (this.fail && what.startsWith(this.fail)) throw new Error('Notion is not reachable.')
  }
  async list() {
    this.check('list')
    const rows = [...this.pages.values()].filter(p => !p.in_trash).map(p => structuredClone(p))
    const hook = this.afterList
    this.afterList = null
    await hook?.()
    return rows
  }
  async create(properties: Record<string, unknown>) {
    this.check('create')
    const id = `p${++this.n}`
    this.pages.set(id, { id, properties: structuredClone(properties) as NotionPage['properties'] })
    return id
  }
  async update(id: string, properties: Record<string, unknown>) {
    this.check('update')
    const p = this.pages.get(id)!
    p.properties = { ...p.properties, ...(structuredClone(properties) as NotionPage['properties']) }
  }
  async trash(id: string) {
    this.check('trash')
    this.pages.get(id)!.in_trash = true
  }
  lockRows() {
    return [...this.pages.values()].filter(p => !p.in_trash && parseLockRow(p))
  }
}

const noLookup = { lookup: async () => { throw new Error('offline') }, sentences: async () => [] }

describe('the password', () => {
  it('is 4 to 8 digits', () => {
    for (const ok of ['1234', '00000000', '48151']) expect(passwordProblem(ok)).toBeNull()
    for (const bad of ['', '123', '123456789', '12a4', '12 34', '１２３４', '-123']) expect(passwordProblem(bad)).toMatch(/4 to 8 digits/)
  })

  it('is kept as a salted hash that only the right digits match', async () => {
    const a = await hashPassword('2468', t0, ROUNDS)
    const b = await hashPassword('2468', t0, ROUNDS)
    expect(a.hash).not.toBe(b.hash) // another salt each time
    expect(JSON.stringify(a)).not.toContain('2468')
    expect(await verifyPassword(a, '2468')).toBe(true)
    expect(await verifyPassword(b, '2468')).toBe(true)
    for (const wrong of ['2469', '02468', '246', '']) expect(await verifyPassword(a, wrong)).toBe(false)
  })

  it('uses many rounds by default, and reads its own number of rounds from the record', async () => {
    const rec = await hashPassword('1357', t0)
    expect(rec.iterations).toBeGreaterThanOrEqual(600_000)
    const t = performance.now()
    expect(await verifyPassword(rec, '1357')).toBe(true)
    expect(performance.now() - t).toBeLessThan(2000) // Chris's parent waits for this
  })
})

describe('wrong tries', () => {
  it('make the next try wait after five, and a right one clears them', () => {
    let tries = { wrong: 0, until: 0 }
    for (let i = 1; i < MAX_TRIES; i++) {
      tries = afterTry(tries, false, t0.getTime())
      expect(waitLeft(tries, t0.getTime())).toBe(0)
    }
    tries = afterTry(tries, false, t0.getTime())
    expect(waitLeft(tries, t0.getTime())).toBe(WAIT_MS)
    expect(waitLeft(tries, t0.getTime() + WAIT_MS)).toBe(0)
    // Every further five wrong tries wait again.
    expect(tries.wrong).toBe(0)
    expect(afterTry(tries, true, t0.getTime())).toEqual({ wrong: 0, until: 0 })
  })

  it('do not wait for hours when the clock was set back', () => {
    const tries = { wrong: 0, until: t0.getTime() + WAIT_MS }
    expect(waitLeft(tries, t0.getTime() - 3_600_000)).toBe(0)
  })
})

describe('the Notion row', () => {
  const page = (properties: Record<string, unknown>, id = 'p1'): NotionPage => ({ id, properties: properties as NotionPage['properties'] })

  it('keeps the hash, tells a person what it is, and reads back the same', async () => {
    const rec = await hashPassword('2468', t0, ROUNDS)
    const props = lockProperties(rec)
    expect(JSON.stringify(props)).toContain('delete this row to reset it')
    expect(parseLockRow(page(props))).toEqual({ pageId: 'p1', record: rec })
  })

  it('is not mistaken for a word, and a word row is not mistaken for it', async () => {
    const props = lockProperties(await hashPassword('2468', t0, ROUNDS))
    // Copies of the app from before this feature see a row with an id but no word in it, and leave it alone.
    const row = parseRow(page(props))
    expect(row).toMatchObject({ wordId: LOCK_ROW_ID, data: null, version: null })
    expect(planSync(new Map(), new Map(), [row])).toEqual([])
    expect(parseLockRow(page({ 'Word': { title: [{ text: { content: 'glimpse' } }] } }))).toBeNull()
  })

  it('reads a damaged one as a row without a password', () => {
    const props = { ...lockProperties({ v: 1, salt: 's', hash: 'h', iterations: 10, setAt: 1 }), 'App data': { rich_text: [{ text: { content: '{"v":1' } }] } }
    expect(parseLockRow(page(props))).toEqual({ pageId: 'p1', record: null })
    const zero = lockProperties({ v: 1, salt: 's', hash: 'h', iterations: 0, setAt: 1 })
    expect(parseLockRow(page(zero))).toEqual({ pageId: 'p1', record: null })
  })
})

describe('nextLock', () => {
  const rec = (setAt: number): LockRecord => ({ v: 1, salt: 's', hash: `h${setAt}`, iterations: 10, setAt })
  const row = (record: LockRecord | null, pageId = 'p') => ({ pageId, record })
  const copy = (record: LockRecord | null, rev = 'a'): LockCopy => ({ record, rev })
  /** Nothing changed on this device while the rows were read. */
  const read = (local: LockCopy | null, rows: LockRow[]) => nextLock(local, local, rows)

  it('follows Notion: a new password arrives, a changed one replaces it, a deleted row clears it', () => {
    expect(read(null, [row(rec(1))])).toEqual(rec(1))
    expect(read(copy(rec(1)), [row(rec(2))])).toEqual(rec(2))
    expect(read(copy(rec(1)), [])).toBeNull()
  })
  it('keeps what was set or removed here while the rows were read', () => {
    expect(nextLock(null, copy(rec(3)), [])).toEqual(rec(3))
    expect(nextLock(copy(rec(1)), copy(rec(3), 'b'), [row(rec(1))])).toEqual(rec(3))
    expect(nextLock(copy(rec(1)), copy(null, 'b'), [row(rec(1))])).toBeNull()
  })
  it('takes the newest of two rows, and a damaged row does not open the lock', () => {
    expect(read(null, [row(rec(5)), row(rec(9)), row(rec(7))])).toEqual(rec(9))
    expect(read(copy(rec(1)), [row(null)])).toEqual(rec(1))
  })
})

describe('set, check and remove', () => {
  let notion: FakeNotion
  beforeEach(async () => {
    await eraseEverything()
    await setLink(LINK)
    notion = new FakeNotion()
  })
  const set = (digits: string, now = t0) => setPassword(notion, digits, now, ROUNDS)

  it('writes one row to Notion and a copy here, and never the digits', async () => {
    expect(await getLock()).toBeNull()
    await set('2468')
    expect(notion.lockRows()).toHaveLength(1)
    expect(await getLock()).toEqual(parseLockRow(notion.lockRows()[0])!.record)
    expect(JSON.stringify([...notion.pages.values()])).not.toContain('2468')
    expect(await exportData()).not.toContain((await getLock())!.hash)

    await set('1357', at(1000)) // a change uses the same row
    expect(notion.pages.size).toBe(1)
    expect(await checkPassword('2468', at(2000))).toMatchObject({ ok: false, triesLeft: MAX_TRIES - 1 })
    expect(await checkPassword('1357', at(2000))).toEqual({ ok: true })
  })

  it('changes nothing here when Notion cannot be reached', async () => {
    notion.fail = 'create'
    await expect(set('2468')).rejects.toThrow('not reachable')
    expect(await getLock()).toBeNull()
    notion.fail = null
    await set('2468')
    notion.fail = 'trash'
    await expect(removePassword(notion)).rejects.toThrow('not reachable')
    expect(await getLock()).not.toBeNull()
  })

  it('refuses digits that are not a password', async () => {
    await expect(set('12')).rejects.toThrow('4 to 8 digits')
    expect(notion.calls).toEqual([])
  })

  it('is removed everywhere, with any extra rows', async () => {
    await set('2468')
    await notion.create(lockProperties(await hashPassword('9999', at(1), ROUNDS)))
    await removePassword(notion)
    expect(notion.lockRows()).toHaveLength(0)
    expect(await getLock()).toBeNull()
    expect(await checkPassword('anything', at(11))).toEqual({ ok: true }) // nothing to check any more
  })

  it('never falls back to an older password when Notion fails half way', async () => {
    const older = await notion.create(lockProperties(await hashPassword('1111', at(0), ROUNDS)))
    const newer = await notion.create(lockProperties(await hashPassword('2222', at(5), ROUNDS)))
    await runSync(notion, noLookup)
    // Removing: the second row cannot be deleted.
    let n = 0
    const trash = notion.trash.bind(notion)
    notion.trash = async id => { if (++n === 2) throw new Error('Notion is not reachable.'); return trash(id) }
    await expect(removePassword(notion)).rejects.toThrow('not reachable')
    expect(notion.lockRows().map(p => p.id)).toEqual([newer])
    await runSync(notion, noLookup)
    expect(await checkPassword('2222', at(10))).toEqual({ ok: true })

    // Setting: the password counts once it is written, also when an extra row cannot be deleted.
    notion.pages.get(older)!.in_trash = false
    notion.trash = async () => { throw new Error('Notion is not reachable.') }
    await set('3333', at(20))
    expect(await checkPassword('3333', at(21))).toEqual({ ok: true })
    await runSync(notion, noLookup)
    expect(await checkPassword('3333', at(22))).toEqual({ ok: true })
  })

  it('waits after five wrong tries, even with the right digits and after a restart', async () => {
    await set('2468')
    for (let i = 0; i < MAX_TRIES - 1; i++) expect(await checkPassword('0000', at(i))).toMatchObject({ ok: false, waitMs: 0, triesLeft: MAX_TRIES - 1 - i })
    expect(await checkPassword('0000', at(10))).toMatchObject({ ok: false, waitMs: WAIT_MS })
    db.close()
    await db.open()
    expect(await checkPassword('2468', at(20))).toMatchObject({ ok: false, waitMs: WAIT_MS - 10 })
    expect(await checkPassword('2468', at(10 + WAIT_MS))).toEqual({ ok: true })
  })

  it('counts tries made at the same moment', async () => {
    await set('2468')
    const all = await Promise.all(Array.from({ length: MAX_TRIES + 3 }, () => checkPassword('0000', t0)))
    expect(all.every(r => !r.ok)).toBe(true)
    expect(await checkPassword('2468', at(1))).toMatchObject({ ok: false })
  })
})

describe('sync', () => {
  let notion: FakeNotion
  beforeEach(async () => {
    await eraseEverything()
    await setLink(LINK)
    notion = new FakeNotion()
  })
  const sync = () => runSync(notion, noLookup)

  it('brings the password to a second device, and no word with it', async () => {
    const id = await addWord(blankDraft('glimpse', DEFAULT_SETTINGS))
    await setPassword(notion, '2468', new Date(), ROUNDS)
    await sync()
    await eraseEverything() // the second device
    await setLink(LINK)
    expect(await sync()).toMatchObject({ received: 1, sent: 0, added: 0, removed: 0, failed: 0 })
    expect((await db.words.toArray()).map(w => w.id)).toEqual([id])
    expect(await checkPassword('2468')).toEqual({ ok: true })
    expect(await checkPassword('1111')).toMatchObject({ ok: false })
  })

  it('clears the password once its row was deleted in Notion', async () => {
    await setPassword(notion, '2468', new Date(), ROUNDS)
    await sync()
    expect(await getLock()).not.toBeNull()
    notion.lockRows()[0].in_trash = true
    await sync()
    expect(await getLock()).toBeNull()
  })

  it('does not undo a password set, or bring back one removed, while it is running', async () => {
    notion.afterList = () => setPassword(notion, '2468', new Date(), ROUNDS)
    await sync()
    expect(await checkPassword('2468')).toEqual({ ok: true })
    expect(await getLock()).not.toBeNull()
    notion.afterList = () => removePassword(notion)
    await sync()
    expect(await getLock()).toBeNull()
    await sync()
    expect(await getLock()).toBeNull()
  })

  it('belongs to the database: another one, or none, does not keep it', async () => {
    await setPassword(notion, '2468', new Date(), ROUNDS)
    await setLink(LINK)
    expect(await getLock()).not.toBeNull()
    await setLink({ ...LINK, databaseId: 'db2', dataSourceId: 'ds2' })
    expect(await getLock()).toBeNull()
    // A sync of the old database that is still running cannot bring its password along.
    await setLink(LINK)
    notion.afterList = () => setLink({ ...LINK, databaseId: 'db2', dataSourceId: 'ds2' })
    await sync()
    expect(await getLock()).toBeNull()
  })

  it('does not carry a password over when the database is changed while it is being saved', async () => {
    for (const other of [{ ...LINK, databaseId: 'db2', dataSourceId: 'ds2' }, null]) {
      await setLink(LINK)
      notion.afterList = () => setLink(other)
      await setPassword(notion, '2468', new Date(), ROUNDS)
      expect(await getLock()).toBeNull()
    }
    // The same while a sync is still getting the database ready.
    await setLink(LINK)
    await runSync(Object.assign(Object.create(notion) as RowStore, { prepare: () => setLink({ ...LINK, databaseId: 'db2', dataSourceId: 'ds2' }) }), noLookup)
    expect(await getLock()).toBeNull()
  })

  it('follows Notion also when the clock was wrong and has been put right', async () => {
    const real = Date.now
    Date.now = () => real() + 86_400_000
    await setPassword(notion, '2468', new Date(Date.now()), ROUNDS).finally(() => { Date.now = real })
    notion.lockRows()[0].in_trash = true
    await sync()
    expect(await getLock()).toBeNull()
  })

  it('leaves the password alone when Notion cannot be read', async () => {
    await setPassword(notion, '2468', new Date(), ROUNDS)
    notion.fail = 'list'
    await expect(sync()).rejects.toThrow()
    expect(await getLock()).not.toBeNull()
  })
})
