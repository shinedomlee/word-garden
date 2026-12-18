/**
 * Talking to Notion from the browser, always through Word Garden's own server (/api/...).
 * Requests go one at a time, about three a second, which is Notion's rate limit.
 */
import { databaseProperties, REQUIRED, type NotionPage } from './notionSchema'
import { APP_HEADER, isJsonResponse } from './shared'

export interface Account {
  workspace: { id: string; name: string | null; icon: string | null }
  user: { name: string | null; email: string | null; avatar: string | null }
  connectedAt: string
}

/** unavailable: no server (plain static hosting or `vite` alone). */
export type ServerState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'not_configured' }
  | { kind: 'signed_out' }
  | { kind: 'signed_in'; account: Account }

export class NotionError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message)
  }
}

const CSRF = { [APP_HEADER]: '1' }
export const SIGN_IN_URL = '/api/auth/login'

export async function fetchServerState(fetchFn: typeof fetch = fetch): Promise<ServerState> {
  try {
    const res = await fetchFn('/api/auth/me', { cache: 'no-store' })
    if (!res.ok || !isJsonResponse(res)) return { kind: 'unavailable' }
    const me = (await res.json()) as { configured: boolean; connected: boolean } & Partial<Account>
    if (!me.configured) return { kind: 'not_configured' }
    if (!me.connected || !me.workspace || !me.user) return { kind: 'signed_out' }
    return { kind: 'signed_in', account: { workspace: me.workspace, user: me.user, connectedAt: me.connectedAt ?? '' } }
  } catch {
    return { kind: 'unavailable' }
  }
}

export async function signOut(fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn('/api/auth/logout', { method: 'POST', headers: CSRF })
}

/* ---------- low-level client ---------- */

export type Method = 'GET' | 'POST' | 'PATCH'
export interface NotionClient {
  request<T>(method: Method, path: string, body?: unknown): Promise<T>
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export function createClient(fetchFn: typeof fetch = (...a) => fetch(...a), gapMs = 340): NotionClient {
  let queue: Promise<unknown> = Promise.resolve()
  let last = 0
  const send = async <T>(method: Method, path: string, body?: unknown): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const wait = last + gapMs - Date.now()
      if (wait > 0) await sleep(wait)
      last = Date.now()
      let res: Response
      try {
        res = await fetchFn(`/api/notion/${path}`, {
          method,
          headers: { ...CSRF, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch {
        throw new NotionError('No connection. Sync will try again later.', 0, 'offline')
      }
      // Notion asks clients to slow down with 429 (and 529 when overloaded): wait and try again.
      if ((res.status === 429 || res.status === 529) && attempt < 4) {
        const after = Number(res.headers.get('Retry-After'))
        await sleep((Number.isFinite(after) && after > 0 ? after : attempt + 1) * 1000)
        continue
      }
      const text = await res.text()
      let data: { message?: string; code?: string; error?: string } = {}
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        throw new NotionError('The Word Garden server is not reachable.', res.status, 'unavailable')
      }
      if (!res.ok) {
        const code = data.code ?? data.error ?? 'error'
        const message =
          code === 'signed_out' ? 'The Notion sign-in has ended. Connect Notion again.'
          : code === 'object_not_found' ? 'Notion could not find it. It may have been removed, or Word Garden no longer has access.'
          : data.message ?? `Notion answered ${res.status}.`
        throw new NotionError(message, res.status, code)
      }
      return data as T
    }
  }
  return {
    request<T>(method: Method, path: string, body?: unknown) {
      const p = queue.then(() => send<T>(method, path, body))
      queue = p.catch(() => undefined)
      return p
    },
  }
}

/* ---------- what the app does in Notion ---------- */

interface List<T> { results: T[]; has_more: boolean; next_cursor: string | null }
interface Titled { title?: { plain_text?: string }[] }
interface RawPage extends NotionPage { url?: string; parent?: { type?: string }; last_edited_time?: string; properties?: Record<string, { type?: string; title?: { plain_text?: string }[] }> }
interface RawDataSource { id: string; title?: { plain_text?: string }[]; properties?: Record<string, unknown>; parent?: { type?: string; database_id?: string }; last_edited_time?: string; url?: string }
interface RawDatabase extends Titled { id: string; url?: string; data_sources?: { id: string; name?: string }[] }

export interface PageChoice { id: string; title: string; url?: string }
export interface DatabaseLink { databaseId: string; dataSourceId: string; title: string; url: string; workspaceId: string }

const titleOf = (t?: { plain_text?: string }[]) => (t ?? []).map(x => x.plain_text ?? '').join('').trim()

/** The rows (pages) Notion keeps for one database, all of them. */
export async function queryAll(c: NotionClient, dataSourceId: string): Promise<NotionPage[]> {
  const out: NotionPage[] = []
  let cursor: string | null = null
  do {
    const body: Record<string, unknown> = { page_size: 100 }
    if (cursor) body.start_cursor = cursor
    const r: List<NotionPage> = await c.request('POST', `data_sources/${dataSourceId}/query`, body)
    out.push(...r.results)
    cursor = r.has_more ? r.next_cursor : null
  } while (cursor)
  return out
}

export const createPage = (c: NotionClient, dataSourceId: string, properties: Record<string, unknown>) =>
  c.request<{ id: string }>('POST', 'pages', { parent: { type: 'data_source_id', data_source_id: dataSourceId }, properties })

export const updatePage = (c: NotionClient, pageId: string, properties: Record<string, unknown>) =>
  c.request<{ id: string }>('PATCH', `pages/${pageId}`, { properties })

export const trashPage = (c: NotionClient, pageId: string) => c.request<{ id: string }>('PATCH', `pages/${pageId}`, { in_trash: true })

/** Pages shared with Word Garden that can hold a new database (database rows are left out). */
export async function sharedPages(c: NotionClient): Promise<PageChoice[]> {
  const r = await c.request<List<RawPage>>('POST', 'search', { filter: { property: 'object', value: 'page' }, page_size: 50, sort: { timestamp: 'last_edited_time', direction: 'descending' } })
  return r.results
    .filter(p => !p.in_trash && (p.parent?.type === 'page_id' || p.parent?.type === 'workspace' || p.parent?.type === 'block_id'))
    .map(p => ({ id: p.id, url: p.url, title: titleOf(Object.values(p.properties ?? {}).find(x => x.type === 'title')?.title) || 'Untitled' }))
}

/** Word Garden databases this Notion connection can already see (for a second device). */
export async function findDatabases(c: NotionClient, workspaceId: string): Promise<DatabaseLink[]> {
  const r = await c.request<List<RawDataSource>>('POST', 'search', { query: 'Word Garden', filter: { property: 'object', value: 'data_source' }, page_size: 25 })
  const links: DatabaseLink[] = []
  for (const ds of r.results) {
    const props = ds.properties ?? {}
    if (!REQUIRED.every(k => k in props) || ds.parent?.type !== 'database_id' || !ds.parent.database_id) continue
    links.push({ databaseId: ds.parent.database_id, dataSourceId: ds.id, title: titleOf(ds.title) || 'Word Garden', url: ds.url ?? '', workspaceId })
  }
  return links
}

/** Make the Word Garden database inside a page. */
export async function createDatabase(c: NotionClient, parentPageId: string, title: string, workspaceId: string): Promise<DatabaseLink> {
  let db = await c.request<RawDatabase>('POST', 'databases', {
    parent: { type: 'page_id', page_id: parentPageId },
    title: [{ type: 'text', text: { content: title } }],
    icon: { type: 'emoji', emoji: '🌱' },
    initial_data_source: { properties: databaseProperties() },
  })
  if (!db.data_sources?.length) db = await c.request<RawDatabase>('GET', `databases/${db.id}`)
  const ds = db.data_sources?.[0]
  if (!ds) throw new NotionError('Notion made the database but did not say where its table is.', 500, 'no_data_source')
  return { databaseId: db.id, dataSourceId: ds.id, title: titleOf(db.title) || title, url: db.url ?? '', workspaceId }
}

/** Add any columns the database is missing (for databases made by an older version of the app). */
export async function ensureColumns(c: NotionClient, dataSourceId: string): Promise<void> {
  const ds = await c.request<RawDataSource>('GET', `data_sources/${dataSourceId}`)
  const have = ds.properties ?? {}
  const missing = Object.fromEntries(Object.entries(databaseProperties()).filter(([k]) => !(k in have)))
  if (Object.keys(missing).length) await c.request('PATCH', `data_sources/${dataSourceId}`, { properties: missing })
}

/** Use an existing database: add any columns it is missing and look up its web address. */
export async function prepareDatabase(c: NotionClient, link: DatabaseLink): Promise<DatabaseLink> {
  await ensureColumns(c, link.dataSourceId)
  const db = await c.request<RawDatabase>('GET', `databases/${link.databaseId}`)
  return { ...link, title: titleOf(db.title) || link.title, url: db.url ?? link.url }
}

/** Move the whole database to Notion's trash (it can be restored there for a while). */
export const trashDatabase = (c: NotionClient, databaseId: string) => c.request('PATCH', `databases/${databaseId}`, { in_trash: true })
