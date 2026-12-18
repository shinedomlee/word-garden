/**
 * How a word looks in the Notion database: readable columns for people, plus a hidden-ish
 * "App data" column with the exact word and schedule so another device can restore it.
 */
import { reviveFsrsCard } from './fsrs'
import { meaningsOf } from './meanings'
import { stageOf, STAGES } from './stats'
import { linkText } from './irregular'
import type { LockRecord } from './parentLock'
import { DIRECTION_LABEL, DIRECTIONS, type CardRec, type Settings, type Word, type WordStatus } from './types'
import { dayKey } from './util'

export const P = {
  word: 'Word',
  meaning: 'Meaning',
  example: 'Example',
  status: 'Status',
  stage: 'Stage',
  next: 'Next review',
  hear: `${DIRECTION_LABEL.hear} (days)`,
  see: `${DIRECTION_LABEL.see} (days)`,
  recall: `${DIRECTION_LABEL.recall} (days)`,
  use: `${DIRECTION_LABEL.use} (days)`,
  reviews: 'Reviews',
  forgotten: 'Forgotten',
  addedBy: 'Added by',
  addedOn: 'Added on',
  metIn: 'Met in',
  tags: 'Tags',
  formOf: 'Irregular form of',
  updated: 'Updated',
  id: 'Word ID',
  data: 'App data',
} as const

export const STATUS_NAME: Record<WordStatus, string> = { inbox: 'Inbox', active: 'Learning', paused: 'Paused' }
const STATUS_FROM_NAME: Record<string, WordStatus> = { inbox: 'inbox', learning: 'active', active: 'active', paused: 'paused' }
const STAGE_COLOR = ['brown', 'yellow', 'green', 'blue', 'purple']

/** Properties for the new database (Notion's initial_data_source.properties). */
export function databaseProperties(): Record<string, unknown> {
  const num = { number: { format: 'number' } }
  return {
    [P.word]: { title: {} },
    [P.meaning]: { rich_text: {} },
    [P.example]: { rich_text: {} },
    [P.status]: { select: { options: [{ name: 'Inbox', color: 'gray' }, { name: 'Learning', color: 'green' }, { name: 'Paused', color: 'orange' }] } },
    [P.stage]: { select: { options: STAGES.map((name, i) => ({ name, color: STAGE_COLOR[i] })) } },
    [P.next]: { date: {} },
    [P.hear]: num,
    [P.see]: num,
    [P.recall]: num,
    [P.use]: num,
    [P.reviews]: num,
    [P.forgotten]: num,
    [P.addedBy]: { rich_text: {} },
    [P.addedOn]: { date: {} },
    [P.metIn]: { rich_text: {} },
    [P.tags]: { multi_select: { options: [] } },
    [P.formOf]: { rich_text: {} },
    [P.updated]: { date: {} },
    [P.id]: { rich_text: {} },
    [P.data]: { rich_text: {} },
  }
}

/** Columns the app relies on; a database without them is not a Word Garden database. */
export const REQUIRED = [P.word, P.id, P.data] as const

/* ---------- text helpers ---------- */

const LIMIT = 2000

/** Notion text in one or more 2000-character pieces (at most 100). */
export function textPieces(s: string, max = 100): { type: 'text'; text: { content: string } }[] {
  if (!s) return []
  const out = []
  for (let i = 0; i < s.length && out.length < max; i += LIMIT) out.push({ type: 'text' as const, text: { content: s.slice(i, i + LIMIT) } })
  return out
}

/** JSON with every non-ASCII character escaped, so cutting it into pieces never splits a character. */
export function asciiJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-￿]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

const rt = (s: string) => ({ rich_text: textPieces(s) })
const date = (d: Date | null) => ({ date: d ? { start: dayKey(d) } : null })
const num = (n: number) => ({ number: Math.round(n * 10) / 10 })

/* ---------- word → row ---------- */

export interface WordData { v: 1; word: Word; cards: CardRec[] }

/** The full Notion properties for one word. */
export function wordProperties(word: Word, cards: CardRec[], settings: Settings): Record<string, unknown> {
  const own = cards.filter(c => c.wordId === word.id)
  const by = (d: (typeof DIRECTIONS)[number]) => own.find(c => c.direction === d)
  const ms = meaningsOf(word)
  const meaning = ms.length === 1 ? ms[0].definition : ms.map((m, i) => `${i + 1}. ${m.definition}`).join('\n')
  const example = ms.map(m => m.example).find(Boolean) ?? word.examples[0] ?? ''
  const learning = word.status === 'active' && word.introducedAt
  const due = learning ? own.filter(c => settings.directions[c.direction]).map(c => c.dueAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null : null
  // Keep the dictionary's candidate senses out of Notion: they can be looked up again.
  const data: WordData = { v: 1, word: { ...word, senses: undefined }, cards: own }
  const json = asciiJson(data)
  if (json.length > LIMIT * 100) throw new Error(`“${word.word}” has too much text to store in Notion.`)
  return {
    [P.word]: { title: textPieces(word.word) },
    [P.meaning]: rt(meaning),
    [P.example]: rt(example),
    [P.status]: { select: { name: STATUS_NAME[word.status] } },
    [P.stage]: { select: { name: STAGES[stageOf(word, own, settings)] } },
    [P.next]: date(due),
    [P.hear]: num(by('hear')?.strengthDays ?? 0),
    [P.see]: num(by('see')?.strengthDays ?? 0),
    [P.recall]: num(by('recall')?.strengthDays ?? 0),
    [P.use]: num(by('use')?.strengthDays ?? 0),
    [P.reviews]: { number: own.reduce((n, c) => n + c.reps, 0) },
    [P.forgotten]: { number: own.reduce((n, c) => n + c.lapses, 0) },
    [P.addedBy]: rt(word.addedBy),
    [P.addedOn]: date(word.createdAt),
    [P.metIn]: rt(word.metIn),
    // Notion option names cannot contain commas.
    [P.tags]: { multi_select: [...new Set(word.tags.map(t => t.replace(/,/g, ' ').trim()).filter(Boolean))].slice(0, 100).map(name => ({ name })) },
    // "past tense of “go”": an irregular form keeps the link to its base word.
    [P.formOf]: rt(word.formOf ? linkText(word.formOf) : ''),
    [P.updated]: { date: { start: word.updatedAt.toISOString() } },
    [P.id]: rt(word.id),
    [P.data]: { rich_text: textPieces(json) },
  }
}

/* ---------- the parent password's row ---------- */

/** In the Word ID column. Copies of the app that do not know this row see an id without a word and leave it alone. */
export const LOCK_ROW_ID = 'word-garden:parent-lock'

export function lockProperties(record: LockRecord): Record<string, unknown> {
  return {
    [P.word]: { title: textPieces('Parent password (delete this row to reset it)') },
    [P.meaning]: rt('Word Garden asks for this password before Settings open and before a word is removed or paused. The digits are not stored here, only a code made from them.'),
    [P.id]: rt(LOCK_ROW_ID),
    [P.data]: rt(asciiJson(record)),
  }
}

/** record: null when the row was damaged. */
export interface LockRow { pageId: string; record: LockRecord | null }

/** A slower hash than this would freeze the password screen. */
const MAX_ITERATIONS = 10_000_000

function reviveLock(raw: string): LockRecord | null {
  try {
    const r = JSON.parse(raw) as LockRecord
    const ok = r?.v === 1 && typeof r.salt === 'string' && typeof r.hash === 'string' && Number.isInteger(r.iterations) && r.iterations > 0 && r.iterations <= MAX_ITERATIONS && Number.isFinite(r.setAt)
    return ok ? { v: 1, salt: r.salt, hash: r.hash, iterations: r.iterations, setAt: r.setAt } : null
  } catch {
    return null
  }
}

/** The parent password in this row, or null when the row is something else. */
export function parseLockRow(page: NotionPage): LockRow | null {
  const p = page.properties ?? {}
  if (plain(p[P.id]?.rich_text).trim() !== LOCK_ROW_ID) return null
  return { pageId: page.id, record: reviveLock(plain(p[P.data]?.rich_text)) }
}

/* ---------- row → word ---------- */

export interface RemoteRow {
  pageId: string
  /** The app's word id, or null for a row someone typed straight into Notion. */
  wordId: string | null
  title: string
  /** What the Status column says now (a person may have changed it in Notion). */
  status: WordStatus | null
  meaning: string
  metIn: string
  addedBy: string
  tags: string[]
  data: WordData | null
  /** data.word.updatedAt in ms, the version the app last wrote. */
  version: number | null
}

interface NotionText { plain_text?: string; text?: { content?: string } }
type Prop = { type?: string; title?: NotionText[]; rich_text?: NotionText[]; select?: { name?: string } | null; multi_select?: { name?: string }[] }
export interface NotionPage { id: string; properties?: Record<string, Prop>; in_trash?: boolean }

const plain = (xs: NotionText[] | undefined) => (xs ?? []).map(x => x.plain_text ?? x.text?.content ?? '').join('')

const toDate = (v: unknown) => (v ? new Date(v as string) : undefined)

/** Turn stored JSON back into a word and cards with real Date objects. */
export function reviveData(raw: string): WordData | null {
  try {
    const d = JSON.parse(raw) as WordData
    if (!d || d.v !== 1 || !d.word?.id || !Array.isArray(d.cards)) return null
    const word: Word = { ...d.word, createdAt: toDate(d.word.createdAt)!, updatedAt: toDate(d.word.updatedAt)!, introducedAt: toDate(d.word.introducedAt) }
    if (!word.introducedAt) delete word.introducedAt
    if (!word.senses) delete word.senses
    const cards = d.cards.map(c => ({ ...c, dueAt: toDate(c.dueAt)!, fsrs: reviveFsrsCard(c.fsrs) }))
    return { v: 1, word, cards }
  } catch {
    return null
  }
}

export function parseRow(page: NotionPage): RemoteRow {
  const p = page.properties ?? {}
  const titleProp = p[P.word] ?? Object.values(p).find(x => x.type === 'title')
  const data = reviveData(plain(p[P.data]?.rich_text))
  const wordId = plain(p[P.id]?.rich_text).trim() || null
  const statusName = p[P.status]?.select?.name?.trim().toLowerCase()
  return {
    pageId: page.id,
    wordId,
    title: plain(titleProp?.title).trim(),
    status: statusName ? STATUS_FROM_NAME[statusName] ?? null : null,
    meaning: plain(p[P.meaning]?.rich_text).trim(),
    metIn: plain(p[P.metIn]?.rich_text).trim(),
    addedBy: plain(p[P.addedBy]?.rich_text).trim(),
    tags: (p[P.tags]?.multi_select ?? []).map(t => t.name ?? '').filter(Boolean),
    data: data && data.word.id === wordId ? data : null,
    version: data && data.word.id === wordId ? data.word.updatedAt.getTime() : null,
  }
}
