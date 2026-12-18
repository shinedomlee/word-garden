import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { addWord, db, deleteWord, eraseEverything, finishPomodoro, stageAnswer, startPomodoro, updateWord, type SyncRec } from '../src/lib/db'
import { blankDraft } from '../src/lib/drafts'
import { P, parseRow, reviveData, textPieces, wordProperties, type NotionPage, type RemoteRow } from '../src/lib/notionSchema'
import { planSync, runSync, setLink, type LocalItem, type RowStore } from '../src/lib/notionSync'
import { DEFAULT_SETTINGS, type CardRec, type Word } from '../src/lib/types'

/* ---------- helpers ---------- */

const t0 = new Date('2026-11-20T10:00:00Z')
const later = (ms: number) => new Date(t0.getTime() + ms)

function word(id: string, opts: Partial<Word> = {}): Word {
  return {
    id, word: id, pos: 'noun', definition: `meaning of ${id}`, originalDefinition: '', examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: [id], stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: 'Parent', status: 'active', mySentence: '', hook: '',
    sourceUrl: '', createdAt: t0, updatedAt: t0, ...opts,
  }
}
const local = (w: Word): LocalItem => ({ word: w, cards: [] })
const locals = (...ws: Word[]) => new Map(ws.map(w => [w.id, local(w)]))
const recs = (...rs: SyncRec[]) => new Map(rs.map(r => [r.wordId, r]))

/** A row as the app writes it, for a word at the given version. */
function row(w: Word, pageId = `page-${w.id}`, over: Partial<RemoteRow> = {}): RemoteRow {
  return {
    pageId, wordId: w.id, title: w.word, status: w.status, meaning: w.definition, metIn: '', addedBy: '', tags: [],
    data: { v: 1, word: w, cards: [] }, version: w.updatedAt.getTime(), ...over,
  }
}
const typedRow = (title: string, pageId = `typed-${title}`): RemoteRow => ({
  pageId, wordId: null, title, status: null, meaning: '', metIn: '', addedBy: '', tags: [], data: null, version: null,
})

/* ---------- plan ---------- */

describe('planSync', () => {
  it('sends new words and receives words this device has never had', () => {
    const a = word('a')
    const b = word('b')
    const plan = planSync(locals(a), recs(), [row(b)])
    expect(plan).toEqual([{ kind: 'create', wordId: 'a' }, { kind: 'pull', row: row(b) }])
  })

  it('sends a word changed here and receives a word changed in another device', () => {
    const synced = t0.getTime()
    const a = word('a', { updatedAt: later(5000) })
    const b = word('b')
    const plan = planSync(locals(a, b), recs({ wordId: 'a', pageId: 'page-a', version: synced }, { wordId: 'b', pageId: 'page-b', version: synced }), [
      row(word('a')),
      row(word('b', { updatedAt: later(9000) })),
    ])
    expect(plan.map(x => x.kind)).toEqual(['update', 'pull'])
  })

  it('lets the newer side win when both changed', () => {
    const plan = planSync(locals(word('a', { updatedAt: later(1000) })), recs({ wordId: 'a', pageId: 'page-a', version: t0.getTime() }), [row(word('a', { updatedAt: later(2000) }))])
    expect(plan[0].kind).toBe('pull')
  })

  it('does nothing when both sides match, and just records the row when that was unknown', () => {
    const a = word('a')
    expect(planSync(locals(a), recs({ wordId: 'a', pageId: 'page-a', version: t0.getTime() }), [row(a)])).toEqual([])
    expect(planSync(locals(a), recs(), [row(a)])).toEqual([{ kind: 'link', wordId: 'a', pageId: 'page-a', version: t0.getTime() }])
  })

  it('follows a Status change made by a person in Notion', () => {
    const a = word('a')
    const plan = planSync(locals(a), recs({ wordId: 'a', pageId: 'page-a', version: t0.getTime() }), [row(a, 'page-a', { status: 'paused' })])
    expect(plan).toEqual([{ kind: 'status', wordId: 'a', pageId: 'page-a', status: 'paused' }])
  })

  it('trashes the rows of words removed here, and writes back rows deleted only in Notion', () => {
    const a = word('a')
    const plan = planSync(locals(a), recs({ wordId: 'a', pageId: 'page-a', version: 1 }, { wordId: 'gone', pageId: 'page-gone', version: 1, deleted: true }, { wordId: 'x', pageId: 'p-x', version: 1, deleted: true }), [
      row(word('gone'), 'page-gone'),
    ])
    expect(plan).toEqual([
      { kind: 'trash', wordId: 'gone', pageId: 'page-gone', why: 'removed' },
      { kind: 'forget', wordId: 'x' },
      { kind: 'create', wordId: 'a' },
    ])
  })

  it('imports words typed into Notion, adopts a typed row for a word without a row, and trashes typed duplicates', () => {
    const a = word('apple')
    const b = word('berry')
    const plan = planSync(locals(a, b), recs({ wordId: 'berry', pageId: 'page-berry', version: t0.getTime() }), [
      row(b),
      typedRow('Apple'),
      typedRow('berry'),
      typedRow('cherry'),
      typedRow('Cherry', 'typed-cherry-2'),
    ])
    expect(plan).toEqual([
      { kind: 'update', wordId: 'apple', pageId: 'typed-Apple' },
      { kind: 'trash', wordId: null, pageId: 'typed-berry', why: 'duplicate' },
      { kind: 'import', row: typedRow('cherry') },
      { kind: 'trash', wordId: null, pageId: 'typed-cherry-2', why: 'duplicate' },
    ])
  })

  it('keeps the newer of two rows that hold the same word', () => {
    const a = word('a', { updatedAt: later(10) })
    const plan = planSync(locals(a), recs({ wordId: 'a', pageId: 'new', version: later(10).getTime() }), [row(word('a'), 'old'), row(a, 'new')])
    expect(plan).toEqual([{ kind: 'trash', wordId: null, pageId: 'old', why: 'duplicate' }])
  })
})

/* ---------- row format ---------- */

describe('Notion rows', () => {
  it('cuts long text into 2000-character pieces', () => {
    const pieces = textPieces('x'.repeat(4500))
    expect(pieces.map(p => p.text.content.length)).toEqual([2000, 2000, 500])
  })

  it('round-trips a word and its schedule through the row, including non-English text', () => {
    const w = word('naïve', { examples: ['She was naïve 😊 about it.'], tags: ['book, chapter 2'], introducedAt: later(1), meanings: [{ pos: 'adj', definition: 'trusting', originalDefinition: 'x'.repeat(3000) }] })
    const cards: CardRec[] = [{ id: 'naïve:see', wordId: 'naïve', direction: 'see', fsrs: { dueAt: later(99), lastReviewAt: later(1) } as unknown as CardRec['fsrs'], dueAt: later(99), strengthDays: 4.26, reps: 2, lapses: 1 }]
    const props = wordProperties(w, cards, DEFAULT_SETTINGS) as Record<string, { rich_text?: { text: { content: string } }[] }>
    expect(props[P.data].rich_text!.length).toBeGreaterThan(1)
    expect(props[P.tags]).toEqual({ multi_select: [{ name: 'book  chapter 2' }] })
    const page: NotionPage = { id: 'p1', properties: props as NotionPage['properties'] }
    const r = parseRow(page)
    expect(r.wordId).toBe('naïve')
    expect(r.status).toBe('active')
    expect(r.version).toBe(t0.getTime())
    expect(r.data!.word.examples[0]).toBe('She was naïve 😊 about it.')
    expect(r.data!.word.introducedAt).toEqual(later(1))
    expect(r.data!.cards[0].dueAt).toEqual(later(99))
    expect((r.data!.cards[0].fsrs as unknown as { lastReviewAt: Date }).lastReviewAt).toEqual(later(1))
    expect(props[P.see]).toEqual({ number: 4.3 })
  })

  it('ignores App data that is not ours', () => {
    expect(reviveData('not json')).toBeNull()
    expect(reviveData('{"v":2}')).toBeNull()
  })
})

/* ---------- full sync against a fake Notion ---------- */

class FakeNotion implements RowStore {
  pages = new Map<string, NotionPage>()
  calls: string[] = []
  private n = 0
  async list() {
    this.calls.push('list')
    return [...this.pages.values()].filter(p => !p.in_trash).map(p => structuredClone(p))
  }
  async create(properties: Record<string, unknown>) {
    const id = `p${++this.n}`
    this.calls.push(`create ${id}`)
    this.pages.set(id, { id, properties: structuredClone(properties) as NotionPage['properties'] })
    return id
  }
  async update(id: string, properties: Record<string, unknown>) {
    this.calls.push(`update ${id}`)
    const p = this.pages.get(id)!
    p.properties = { ...p.properties, ...(structuredClone(properties) as NotionPage['properties']) }
  }
  async trash(id: string) {
    this.calls.push(`trash ${id}`)
    this.pages.get(id)!.in_trash = true
  }
  /** What a person sees in Notion. */
  column(name: string) {
    return [...this.pages.values()].filter(p => !p.in_trash).map(p => parseRow(p)).map(r => (name === 'title' ? r.title : name === 'status' ? r.status : r.meaning))
  }
}

const noLookup = async () => { throw new Error('offline') }
const LINK = { databaseId: 'db1', dataSourceId: 'ds1', title: 'Word Garden', url: '', workspaceId: 'w1' }

describe('runSync', () => {
  beforeEach(async () => {
    await eraseEverything()
    await setLink(LINK)
  })

  it('sends words, restores them on an empty device, and keeps both sides in step', async () => {
    const notion = new FakeNotion()
    const id = await addWord({ ...blankDraft('embroidery', DEFAULT_SETTINGS), definition: 'stitched pictures' })
    await addWord(blankDraft('glimpse', DEFAULT_SETTINGS))

    const first = await runSync(notion, { lookup: noLookup })
    expect(first).toMatchObject({ sent: 2, received: 0, failed: 0 })
    expect(notion.column('title').sort()).toEqual(['embroidery', 'glimpse'])

    // Nothing changed: only the list call.
    notion.calls = []
    await runSync(notion, { lookup: noLookup })
    expect(notion.calls).toEqual(['list'])

    // A review changes the schedule, which is sent.
    const p = await startPomodoro(15)
    await stageAnswer(p.id, (await db.cards.get(`${id}:see`))!, { grade: 3, correct: true, graded: true, answer: 'embroidery', ms: 3000, hints: 0, format: 'choice' }, 1)
    await finishPomodoro(p.id)
    const page = (await db.sync.get(id))!.pageId
    notion.calls = []
    await runSync(notion, { lookup: noLookup })
    expect(notion.calls).toEqual(['list', `update ${page}`])
    const reps = parseRow(notion.pages.get(page)!).data!.cards.find(c => c.direction === 'see')!.reps
    expect(reps).toBe(1)

    // A new device (or erased one) gets everything back, schedule included.
    await eraseEverything()
    await setLink(LINK)
    const restore = await runSync(notion, { lookup: noLookup })
    expect(restore).toMatchObject({ sent: 0, received: 2 })
    expect((await db.words.get(id))!.word).toBe('embroidery')
    expect((await db.cards.get(`${id}:see`))!.reps).toBe(1)
    expect((await db.cards.get(`${id}:see`))!.dueAt).toBeInstanceOf(Date)
  })

  it('follows Status changes and new words typed into Notion, and trashes removed words', async () => {
    const notion = new FakeNotion()
    const id = await addWord(blankDraft('harbor', DEFAULT_SETTINGS))
    await runSync(notion, { lookup: noLookup })

    // In Notion: pause "harbor" and type a new word with a meaning.
    const page = (await db.sync.get(id))!.pageId
    notion.pages.get(page)!.properties![P.status] = { select: { name: 'Paused' } }
    notion.pages.set('typed', { id: 'typed', properties: { [P.word]: { title: [{ plain_text: 'meadow' }] }, [P.meaning]: { rich_text: [{ plain_text: 'a field of grass' }] } } })
    // review: words typed into Notion also get example sentences that use them
    const r = await runSync(notion, { lookup: noLookup, sentences: async w => (w === 'meadow' ? ['Cows ate grass in the meadow.', 'It is sunny.'] : []) })
    expect(r).toMatchObject({ received: 1, added: 1, failed: 0 })
    expect((await db.words.get(id))!.status).toBe('paused')
    const meadow = (await db.words.toArray()).find(w => w.word === 'meadow')!
    expect(meadow.status).toBe('inbox')
    expect(meadow.definition).toBe('a field of grass')
    expect(meadow.examples).toEqual(['Cows ate grass in the meadow.'])
    expect(parseRow(notion.pages.get('typed')!).wordId).toBe(meadow.id)
    expect(parseRow(notion.pages.get('typed')!).status).toBe('inbox')

    // Edit and remove in the app.
    await updateWord(meadow.id, { metIn: 'Charlotte’s Web' })
    await deleteWord(id)
    notion.calls = []
    const r2 = await runSync(notion, { lookup: noLookup })
    expect(r2).toMatchObject({ sent: 1, removed: 1 })
    expect(notion.calls).toEqual(['list', `trash ${page}`, 'update typed'])
    expect(await db.sync.get(id)).toBeUndefined()
    expect(notion.column('title')).toEqual(['meadow'])
  })
})
