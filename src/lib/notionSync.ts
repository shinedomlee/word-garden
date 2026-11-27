/**
 * Two-way sync between this device and the Notion database.
 *
 * Every word has one row. The row's "App data" column holds the word and its schedule; the word's
 * updatedAt is its version. The newer side wins. A person can also, in Notion:
 *   - type a new word into an empty row → it arrives in the Inbox here;
 *   - change Status (Learning / Paused / Inbox) → the word follows here.
 * Removing a word happens in the app; a row deleted only in Notion is written again from this device.
 */
import { addWord, cachedLookup, db, getSettings, type SyncRec } from './db'
import { blankDraft, draftFromLookup } from './drafts'
import { withPrimary } from './meanings'
import { createPage, NotionError, queryAll, trashPage, updatePage, type DatabaseLink, type NotionClient } from './notion'
import { parseRow, wordProperties, type NotionPage, type RemoteRow } from './notionSchema'
import type { CardRec, Sense, Settings, Word, WordStatus } from './types'

/* ---------- plan (pure) ---------- */

export interface LocalItem { word: Word; cards: CardRec[] }

export type Action =
  | { kind: 'create'; wordId: string }
  | { kind: 'update'; wordId: string; pageId: string }
  | { kind: 'pull'; row: RemoteRow }
  | { kind: 'status'; wordId: string; pageId: string; status: WordStatus }
  | { kind: 'link'; wordId: string; pageId: string; version: number }
  | { kind: 'trash'; wordId: string | null; pageId: string; why: 'removed' | 'duplicate' }
  | { kind: 'forget'; wordId: string }
  | { kind: 'import'; row: RemoteRow }

export function planSync(locals: Map<string, LocalItem>, recs: Map<string, SyncRec>, rows: RemoteRow[]): Action[] {
  const actions: Action[] = []
  const byWord = new Map<string, RemoteRow>()
  const typed: RemoteRow[] = []
  for (const row of rows) {
    if (!row.wordId) {
      if (row.title) typed.push(row)
      continue
    }
    const seen = byWord.get(row.wordId)
    if (!seen) byWord.set(row.wordId, row)
    else {
      // Two rows for one word (a row was duplicated in Notion): keep the newer, trash the other.
      const keep = (row.version ?? 0) > (seen.version ?? 0) ? row : seen
      const drop = keep === row ? seen : row
      byWord.set(row.wordId, keep)
      actions.push({ kind: 'trash', wordId: null, pageId: drop.pageId, why: 'duplicate' })
    }
  }

  // Words removed on this device: their rows go to the trash.
  for (const [id, rec] of recs) {
    if (!rec.deleted) continue
    const row = byWord.get(id)
    if (row) actions.push({ kind: 'trash', wordId: id, pageId: row.pageId, why: 'removed' })
    else actions.push({ kind: 'forget', wordId: id })
    byWord.delete(id)
  }

  const claimed = new Set<string>()
  for (const [id, local] of locals) {
    const row = byWord.get(id)
    if (!row) {
      // A row typed into Notion for a word this device already has becomes that word's row.
      const twin = typed.find(t => !claimed.has(t.pageId) && t.title.toLowerCase() === local.word.word.toLowerCase())
      if (twin) {
        claimed.add(twin.pageId)
        actions.push({ kind: 'update', wordId: id, pageId: twin.pageId })
      } else actions.push({ kind: 'create', wordId: id })
      continue
    }
    byWord.delete(id)
    if (!row.data || row.version === null) {
      actions.push({ kind: 'update', wordId: id, pageId: row.pageId })
      continue
    }
    // The app always writes Status and App data together, so a difference means a person changed Status.
    if (row.status && row.status !== row.data.word.status) {
      actions.push({ kind: 'status', wordId: id, pageId: row.pageId, status: row.status })
      continue
    }
    const localV = local.word.updatedAt.getTime()
    const rec = recs.get(id)
    const synced = rec && rec.pageId === row.pageId ? rec.version : null
    if (localV === row.version) {
      if (synced !== localV) actions.push({ kind: 'link', wordId: id, pageId: row.pageId, version: localV })
      continue
    }
    const localChanged = synced === null || localV !== synced
    const remoteChanged = synced === null || row.version !== synced
    if (localChanged && !remoteChanged) actions.push({ kind: 'update', wordId: id, pageId: row.pageId })
    else if (remoteChanged && !localChanged) actions.push({ kind: 'pull', row })
    else actions.push(localV > row.version ? { kind: 'update', wordId: id, pageId: row.pageId } : { kind: 'pull', row })
  }

  // Rows for words this device has never had.
  for (const row of byWord.values()) {
    if (row.data) actions.push({ kind: 'pull', row })
  }
  const localTexts = new Set([...locals.values()].map(l => l.word.word.toLowerCase()))
  for (const row of typed) {
    if (claimed.has(row.pageId)) continue
    if (localTexts.has(row.title.toLowerCase())) actions.push({ kind: 'trash', wordId: null, pageId: row.pageId, why: 'duplicate' })
    else {
      localTexts.add(row.title.toLowerCase())
      actions.push({ kind: 'import', row })
    }
  }
  return actions
}

/* ---------- run ---------- */

export interface RowStore {
  list(): Promise<NotionPage[]>
  create(properties: Record<string, unknown>): Promise<string>
  update(pageId: string, properties: Record<string, unknown>): Promise<void>
  trash(pageId: string): Promise<void>
}

export function notionStore(c: NotionClient, link: DatabaseLink): RowStore {
  return {
    list: () => queryAll(c, link.dataSourceId),
    create: async props => (await createPage(c, link.dataSourceId, props)).id,
    update: async (id, props) => void (await updatePage(c, id, props)),
    trash: async id => void (await trashPage(c, id)),
  }
}

export interface SyncSummary { sent: number; received: number; added: number; removed: number; failed: number; firstError?: string }

export interface SyncStatus {
  state: 'idle' | 'running' | 'error'
  /** When the last sync finished without errors (ISO). */
  lastSuccess?: string
  message?: string
  progress?: { done: number; total: number }
  summary?: SyncSummary
}

export interface NotionLinkState { link: DatabaseLink }

export async function getLink(): Promise<DatabaseLink | null> {
  return ((await db.kv.get('notion'))?.value as NotionLinkState | undefined)?.link ?? null
}
export async function setLink(link: DatabaseLink | null): Promise<void> {
  if (link) await db.kv.put({ key: 'notion', value: { link } satisfies NotionLinkState })
  else await db.kv.delete('notion')
}
/** Forget which rows hold which words, e.g. after the database was removed. */
export async function clearSyncRecords(): Promise<void> {
  await db.sync.clear()
}

export async function getStatus(): Promise<SyncStatus> {
  return ((await db.kv.get('syncStatus'))?.value as SyncStatus | undefined) ?? { state: 'idle' }
}
async function setStatus(patch: Partial<SyncStatus>): Promise<void> {
  const cur = await getStatus()
  await db.kv.put({ key: 'syncStatus', value: { ...cur, ...patch } })
}

export interface RunOptions {
  /** Dictionary lookup for words typed into Notion; defaults to the cached app lookup. */
  lookup?: (word: string) => Promise<{ data: Parameters<typeof draftFromLookup>[1]; simple: Sense[] }>
}

async function loadLocal(id: string): Promise<LocalItem | null> {
  const word = await db.words.get(id)
  if (!word) return null
  return { word, cards: await db.cards.where('wordId').equals(id).toArray() }
}

async function pushWord(store: RowStore, settings: Settings, wordId: string, pageId: string | null): Promise<void> {
  const item = await loadLocal(wordId)
  if (!item) return
  const props = wordProperties(item.word, item.cards, settings)
  const id = pageId ?? (await store.create(props))
  if (pageId) await store.update(pageId, props)
  await db.sync.put({ wordId, pageId: id, version: item.word.updatedAt.getTime() })
}

async function pullRow(row: RemoteRow): Promise<void> {
  const d = row.data!
  await db.transaction('rw', db.words, db.cards, db.sync, async () => {
    await db.words.put(d.word)
    await db.cards.where('wordId').equals(d.word.id).delete()
    await db.cards.bulkPut(d.cards)
    await db.sync.put({ wordId: d.word.id, pageId: row.pageId, version: d.word.updatedAt.getTime() })
  })
}

async function importRow(row: RemoteRow, settings: Settings, opts: RunOptions): Promise<string> {
  const lookup = opts.lookup ?? cachedLookup
  const base = { ...settings, addedBy: row.addedBy || 'Notion' }
  let draft = blankDraft(row.title, base)
  let senses: Sense[] = []
  try {
    const r = await lookup(row.title)
    const s = draftFromLookup(row.title, r.data, r.simple, base, row.metIn)
    draft = s.draft
    senses = s.senses
  } catch {
    // Offline or not in the dictionary: a parent fills it in from the Inbox.
  }
  if (row.meaning) draft = withPrimary({ ...draft, meanings: [{ pos: draft.meanings?.[0]?.pos ?? '', definition: row.meaning, originalDefinition: row.meaning, example: draft.meanings?.[0]?.example }] })
  return addWord({ ...draft, metIn: row.metIn || draft.metIn, tags: row.tags, senses }, 'inbox')
}

let running: Promise<SyncSummary> | null = null

/** Sync now. Calls made while a sync runs share that sync. */
export function runSync(store: RowStore, opts: RunOptions = {}): Promise<SyncSummary> {
  running ??= doSync(store, opts).finally(() => { running = null })
  return running
}

async function doSync(store: RowStore, opts: RunOptions): Promise<SyncSummary> {
  const summary: SyncSummary = { sent: 0, received: 0, added: 0, removed: 0, failed: 0 }
  await setStatus({ state: 'running', message: undefined, progress: { done: 0, total: 0 } })
  try {
    const settings = await getSettings()
    const rows = (await store.list()).filter(p => !p.in_trash).map(parseRow)
    const [words, cards, recs] = await Promise.all([db.words.toArray(), db.cards.toArray(), db.sync.toArray()])
    const cardsBy = new Map<string, CardRec[]>()
    for (const c of cards) cardsBy.set(c.wordId, [...(cardsBy.get(c.wordId) ?? []), c])
    const locals = new Map(words.map(w => [w.id, { word: w, cards: cardsBy.get(w.id) ?? [] }]))
    const actions = planSync(locals, new Map(recs.map(r => [r.wordId, r])), rows)
    const work = actions.filter(a => a.kind !== 'link' && a.kind !== 'forget')
    let done = 0
    for (const a of actions) {
      try {
        switch (a.kind) {
          case 'create': await pushWord(store, settings, a.wordId, null); summary.sent++; break
          case 'update': await pushWord(store, settings, a.wordId, a.pageId); summary.sent++; break
          case 'pull': await pullRow(a.row); summary.received++; break
          case 'status':
            await db.words.update(a.wordId, { status: a.status, updatedAt: new Date() })
            await pushWord(store, settings, a.wordId, a.pageId)
            summary.received++
            break
          case 'link': await db.sync.put({ wordId: a.wordId, pageId: a.pageId, version: a.version }); break
          case 'forget': await db.sync.delete(a.wordId); break
          case 'trash':
            try {
              await store.trash(a.pageId)
            } catch (e) {
              if (!(e instanceof NotionError && (e.status === 404 || e.code === 'object_not_found'))) throw e
            }
            if (a.wordId) await db.sync.delete(a.wordId)
            summary.removed++
            break
          case 'import': {
            const id = await importRow(a.row, settings, opts)
            await pushWord(store, settings, id, a.row.pageId)
            summary.added++
            break
          }
        }
      } catch (e) {
        // A sign-in or connection problem stops the sync; anything else skips this one word.
        if (e instanceof NotionError && (e.code === 'signed_out' || e.code === 'offline' || e.code === 'unavailable')) throw e
        summary.failed++
        summary.firstError ??= e instanceof Error ? e.message : String(e)
      }
      if (a.kind !== 'link' && a.kind !== 'forget') await setStatus({ progress: { done: ++done, total: work.length } })
    }
    await setStatus(
      summary.failed
        ? { state: 'error', message: `${summary.failed} ${summary.failed === 1 ? 'word' : 'words'} could not sync: ${summary.firstError}`, progress: undefined, summary }
        : { state: 'idle', lastSuccess: new Date().toISOString(), message: undefined, progress: undefined, summary },
    )
    return summary
  } catch (e) {
    await setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e), progress: undefined })
    throw e
  }
}

/** Is there anything on this device that Notion does not have yet? */
export async function hasUnsyncedChanges(): Promise<boolean> {
  const [words, recs] = await Promise.all([db.words.toArray(), db.sync.toArray()])
  const by = new Map(recs.map(r => [r.wordId, r]))
  return recs.some(r => r.deleted) || words.some(w => by.get(w.id)?.version !== w.updatedAt.getTime())
}

