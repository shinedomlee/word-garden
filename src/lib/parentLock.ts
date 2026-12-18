/**
 * The parent password: 4 to 8 digits asked before Settings open and before a word is removed or paused.
 *
 * It belongs to the Notion database, so every device with that garden has the same one. Notion holds a
 * salted hash in a row of its own and is the source of truth; each device keeps a copy to check against
 * offline. Deleting the row in Notion resets a forgotten password. A child lock, not strong security:
 * whoever can open the database can delete that row.
 */
import { db } from './db'
import { lockProperties, parseLockRow, type LockRow } from './notionSchema'
import type { RowStore } from './notionSync'
import { uid } from './util'

/** The password as it is stored, never the digits. iterations: the work one guess takes. */
export interface LockRecord { v: 1; salt: string; hash: string; iterations: number; setAt: number }
/** This device's copy. record null: no password. rev: new whenever the copy changes. */
export interface LockCopy { record: LockRecord | null; rev: string }
export interface Tries { wrong: number; until: number }

/* ---------- rules (pure) ---------- */

export const MAX_DIGITS = 8
const DIGITS = /^[0-9]{4,8}$/
export const passwordProblem = (digits: string): string | null => (DIGITS.test(digits) ? null : 'Use 4 to 8 digits.')

/** After this many wrong tries in a row, the next one has to wait. */
export const MAX_TRIES = 5
export const WAIT_MS = 60_000
const NO_TRIES: Tries = { wrong: 0, until: 0 }

export function afterTry(tries: Tries, right: boolean, now: number): Tries {
  if (right) return NO_TRIES
  const wrong = tries.wrong + 1
  return wrong >= MAX_TRIES ? { wrong: 0, until: now + WAIT_MS } : { wrong, until: 0 }
}
/** A wait longer than was ever set means that the device's clock was set back: it is over. */
export function waitLeft(tries: Tries, now: number): number {
  const left = tries.until - now
  return left > 0 && left <= WAIT_MS ? left : 0
}

/**
 * The password after reading Notion's rows. before: this device's copy when that reading began. If it has
 * changed since (set, removed, or another database chosen), it is newer than the rows. A row that cannot be
 * read does not open the lock.
 */
export function nextLock(before: LockCopy | null, local: LockCopy | null, rows: LockRow[]): LockRecord | null {
  if (local?.rev !== before?.rev) return local?.record ?? null
  const records = rows.flatMap(r => r.record ?? []).sort((a, b) => b.setAt - a.setAt)
  return records[0] ?? (rows.length ? local?.record ?? null : null)
}

/* ---------- hash ---------- */

const ITERATIONS = 600_000
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

async function derive(digits: string, salt: string, iterations: number): Promise<string> {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', text.encode(digits), 'PBKDF2', false, ['deriveBits'])
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(salt), iterations }, key, 256)))
}

export async function hashPassword(digits: string, now = new Date(), iterations = ITERATIONS): Promise<LockRecord> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)))
  return { v: 1, salt, hash: await derive(digits, salt, iterations), iterations, setAt: now.getTime() }
}
export const verifyPassword = async (record: LockRecord, digits: string): Promise<boolean> =>
  (await derive(digits, record.salt, record.iterations)) === record.hash

/* ---------- this device ---------- */

const COPY = 'parentLock'
const TRIES = 'parentTries'

export const getLockCopy = async (): Promise<LockCopy | null> => ((await db.kv.get(COPY))?.value as LockCopy | undefined) ?? null
const getTries = async () => ((await db.kv.get(TRIES))?.value as Tries | undefined) ?? NO_TRIES
const putCopy = (record: LockRecord | null) => db.kv.put({ key: COPY, value: { record, rev: uid() } satisfies LockCopy })

/** The password set for this garden, or null. */
export const getLock = async (): Promise<LockRecord | null> => (await getLockCopy())?.record ?? null

/** For when this device moves to another database (or none). */
export async function forgetLock(): Promise<void> {
  await db.kv.delete(TRIES)
  await putCopy(null)
}

/** Brings this device's copy in line with the rows a sync has read. before: the copy when that sync began. */
export async function mirrorLock(rows: LockRow[], before: LockCopy | null): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    const copy = await getLockCopy()
    const next = nextLock(before, copy, rows)
    if (next?.hash === copy?.record?.hash) return
    await putCopy(next)
    console.info(`parent password: ${next ? 'updated from Notion' : 'its row was deleted in Notion, so it is off'}`)
  })
}

export type Check = { ok: true } | { ok: false; waitMs: number; triesLeft: number }
const refused = (tries: Tries, waitMs: number): Check => ({ ok: false, waitMs, triesLeft: waitMs ? 0 : MAX_TRIES - tries.wrong })

/** Checks the digits against this device's copy, and counts wrong tries (kept through a restart). */
export async function checkPassword(digits: string, now = new Date()): Promise<Check> {
  const record = await getLock()
  if (!record) return { ok: true }
  const right = await verifyPassword(record, digits)
  return db.transaction('rw', db.kv, async (): Promise<Check> => {
    const before = await getTries()
    const waiting = waitLeft(before, now.getTime())
    if (waiting) return refused(before, waiting)
    const after = afterTry(before, right, now.getTime())
    await db.kv.put({ key: TRIES, value: after })
    if (right) return { ok: true }
    if (after.until) console.warn(`parent password: ${MAX_TRIES} wrong tries in a row`)
    return refused(after, waitLeft(after, now.getTime()))
  })
}
/** How long the next try has to wait. */
export const tryWait = async (now = new Date()): Promise<number> => waitLeft(await getTries(), now.getTime())

/* ---------- set and remove: Notion first, then this device ---------- */

const lockRows = async (store: RowStore): Promise<LockRow[]> => (await store.list()).filter(p => !p.in_trash).flatMap(p => parseLockRow(p) ?? [])

/** Stores what was just written to Notion, unless this device moved to another database meanwhile. */
async function keepHere(record: LockRecord | null, before: LockCopy | null): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    if ((await getLockCopy())?.rev !== before?.rev) return
    await db.kv.delete(TRIES)
    await putCopy(record)
  })
}

/** Sets or changes the password for every device with this garden. iterations: fewer only in tests. */
export async function setPassword(store: RowStore, digits: string, now = new Date(), iterations = ITERATIONS): Promise<void> {
  const problem = passwordProblem(digits)
  if (problem) throw new Error(problem)
  const record = await hashPassword(digits, now, iterations)
  const before = await getLockCopy()
  await store.prepare?.()
  const [row, ...extra] = await lockRows(store)
  if (row) await store.update(row.pageId, lockProperties(record))
  else await store.create(lockProperties(record))
  await keepHere(record, before)
  console.info('parent password: set')
  // The newest row counts, so older ones left behind do no harm.
  for (const r of extra) await store.trash(r.pageId).catch(e => console.warn('parent password: an older row could not be deleted', e))
}

export async function removePassword(store: RowStore): Promise<void> {
  const before = await getLockCopy()
  // The newest last: if Notion fails half way, the password stays the same and not an older one.
  const rows = (await lockRows(store)).sort((a, b) => (a.record?.setAt ?? 0) - (b.record?.setAt ?? 0))
  for (const r of rows) await store.trash(r.pageId)
  await keepHere(null, before)
  console.info('parent password: removed')
}
