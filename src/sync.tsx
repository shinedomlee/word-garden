/**
 * The Notion account and sync, shared by the whole app: who is signed in, which database is linked,
 * and automatic syncing (on start, after changes, when back online).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, onLocalChange } from './lib/db'
import { createClient, fetchServerState, NotionError, signOut as serverSignOut, type DatabaseLink, type NotionClient, type ServerState } from './lib/notion'
import { notionStore, runSync, type NotionLinkState, type SyncStatus, type SyncSummary } from './lib/notionSync'
import { useToast } from './ui'

interface SyncCtx {
  server: ServerState
  client: NotionClient
  link: DatabaseLink | null
  /** The linked database belongs to a different Notion workspace than the one signed in. */
  otherWorkspace: boolean
  /** Signed in to the account the linked database is in. */
  canSync: boolean
  status: SyncStatus
  refreshServer: () => Promise<ServerState>
  syncNow: (quiet?: boolean) => Promise<SyncSummary | null>
  signOut: () => Promise<void>
}

const Ctx = createContext<SyncCtx | null>(null)
export function useSync(): SyncCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useSync needs SyncProvider')
  return c
}

const AFTER_CHANGE_MS = 15_000
const REFRESH_AFTER_MS = 5 * 60_000

const REASON: Record<string, string> = {
  cancelled: 'Notion sign-in was cancelled.',
  state: 'The sign-in took too long or came from another tab. Please try again.',
  token: 'Notion did not accept the sign-in. Check the integration settings and try again.',
  not_configured: 'The server has no Notion keys yet. See the README.',
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const toast = useToast()
  const [server, setServer] = useState<ServerState>({ kind: 'loading' })
  const client = useMemo(() => createClient(), [])
  const link = useLiveQuery(async () => ((await db.kv.get('notion'))?.value as NotionLinkState | undefined)?.link ?? null, []) ?? null
  const status = useLiveQuery(async () => ((await db.kv.get('syncStatus'))?.value as SyncStatus | undefined) ?? { state: 'idle' as const }, []) ?? { state: 'idle' as const }
  const otherWorkspace = server.kind === 'signed_in' && !!link && link.workspaceId !== server.account.workspace.id
  const canSync = server.kind === 'signed_in' && !!link && !otherWorkspace

  const refreshServer = useCallback(async () => {
    const s = await fetchServerState()
    setServer(s)
    return s
  }, [])

  // Latest values for timers and listeners.
  const live = useRef({ canSync, link, status, server })
  live.current = { canSync, link, status, server }

  const syncNow = useCallback(async (quiet = false) => {
    const { canSync: ok, link: l } = live.current
    if (!ok || !l) return null
    try {
      const r = await runSync(notionStore(client, l))
      if (!quiet) {
        const parts = [r.sent && `${r.sent} sent`, r.received && `${r.received} received`, r.added && `${r.added} new from Notion`, r.removed && `${r.removed} removed`].filter(Boolean)
        toast(r.failed ? `Synced with problems: ${r.firstError}` : parts.length ? `Synced with Notion: ${parts.join(', ')}.` : 'Notion is up to date.')
      }
      return r
    } catch (e) {
      if (e instanceof NotionError && e.code === 'signed_out') void refreshServer()
      if (!quiet || !(e instanceof NotionError && e.code === 'offline')) toast(e instanceof Error ? e.message : 'Sync failed.')
      return null
    }
  }, [client, refreshServer, toast])

  const signOut = useCallback(async () => {
    await serverSignOut().catch(() => undefined)
    await refreshServer()
  }, [refreshServer])

  // Who is signed in, and the outcome of a sign-in that just came back from Notion.
  useEffect(() => {
    void refreshServer()
    const q = new URLSearchParams(window.location.search)
    const outcome = q.get('notion')
    if (outcome) {
      toast(outcome === 'connected' ? 'Notion is connected.' : REASON[q.get('reason') ?? ''] ?? `Notion sign-in failed (${q.get('reason') ?? 'unknown'}).`)
      history.replaceState(null, '', `${window.location.pathname}${window.location.hash || '#settings'}`)
    }
  }, [refreshServer, toast])

  // Sync when the app opens (or the database gets linked).
  const linkedKey = canSync ? link?.dataSourceId : null
  useEffect(() => {
    if (linkedKey) void syncNow(true)
  }, [linkedKey, syncNow])

  // Sync a little while after changes, when back online, and when the app returns after a while.
  useEffect(() => {
    let timer: number | undefined
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void syncNow(true), AFTER_CHANGE_MS)
    }
    const off = onLocalChange(() => { if (live.current.canSync) soon() })
    // The app may have been opened without a connection: then ask who is signed in first, which starts a sync.
    const again = () => void (live.current.server.kind === 'unavailable' ? refreshServer() : syncNow(true))
    const visible = () => {
      const last = live.current.status.lastSuccess ? Date.parse(live.current.status.lastSuccess) : 0
      if (document.visibilityState === 'visible' && Date.now() - last > REFRESH_AFTER_MS) again()
    }
    window.addEventListener('online', again)
    document.addEventListener('visibilitychange', visible)
    return () => {
      off()
      window.clearTimeout(timer)
      window.removeEventListener('online', again)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [syncNow, refreshServer])

  const value = useMemo<SyncCtx>(() => ({ server, client, link, otherWorkspace, canSync, status, refreshServer, syncNow, signOut }), [server, client, link, otherWorkspace, canSync, status, refreshServer, syncNow, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
