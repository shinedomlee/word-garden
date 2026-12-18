/**
 * Word Garden's small server: Notion sign-in (OAuth), a narrow proxy to the Notion API, example
 * sentences from Tatoeba, the sentence checker (Claude or Gemini) and the natural voice (Google).
 *
 * It runs as a Cloudflare Pages Function (functions/api/[[route]].ts). The Notion token never reaches
 * the browser: it lives in an encrypted, HttpOnly cookie, and the browser calls /api/notion/... instead
 * of api.notion.com (which does not allow browser calls anyway).
 */

import Anthropic from '@anthropic-ai/sdk'
import type { CheckInput } from '../src/lib/sentenceCheck'
import { APP_HEADER, cleanSpeech, fitsSpeech, isSpeechLang, pickModel, type SpeechStatus } from '../src/lib/shared'
import { modelsFor, type ServerModel } from './checkModels'
import { geminiChecker } from './geminiCheck'
import { CHECK_TIMEOUT_MS, checkSentence, claudeChecker, validateCheck, type CheckClient, type Checker } from './sentenceCheck'
import { FREE_CHARS_PER_MONTH, googleSpeech, speechAudio, speechUsed, type SpeechStore } from './speech'
import { fromBase64 } from './base64'

export interface Env {
  NOTION_CLIENT_ID?: string
  NOTION_CLIENT_SECRET?: string
  /** Any long random string. Used to encrypt the session cookie. */
  SESSION_SECRET?: string
  /** Optional. Defaults to <site>/api/auth/callback. Must match a redirect URI in the Notion integration. */
  NOTION_REDIRECT_URI?: string
  /** Optional. Turns on the sentence checker with Claude, together with ALLOWED_EMAILS. */
  ANTHROPIC_API_KEY?: string
  /** Optional. Turns on the sentence checker with Gemini, together with ALLOWED_EMAILS. Used before Claude when both are set. */
  GEMINI_API_KEY?: string
  /** Comma-separated Notion account emails allowed to use the sentence checker and the natural voice (they can cost money). */
  ALLOWED_EMAILS?: string
  /** Optional. Turns on the natural voice (Google Cloud Text-to-Speech), together with SPEECH and ALLOWED_EMAILS. */
  GOOGLE_TTS_API_KEY?: string
  /** Optional KV namespace (wrangler.toml) that keeps the natural-voice sounds and this month's character count. */
  SPEECH?: SpeechStore
}

/** Things the server creates that tests replace. */
export interface Deps {
  anthropic?: (apiKey: string) => CheckClient
  now?: () => Date
}

export interface Session {
  accessToken: string
  refreshToken: string | null
  botId: string
  workspace: { id: string; name: string | null; icon: string | null }
  user: { name: string | null; email: string | null; avatar: string | null }
  connectedAt: string
}

export const NOTION_VERSION = '2026-03-11'
const NOTION = 'https://api.notion.com/v1'
const SESSION_COOKIE = 'wg_session'
const STATE_COOKIE = 'wg_oauth_state'
const SESSION_MAX_AGE = 400 * 24 * 3600
/** Browsers send this header only from our own pages; it blocks cross-site requests. */
export const CSRF_HEADER = APP_HEADER

type Fetch = typeof fetch

/** The Notion endpoints the app needs. Everything else is refused. */
const ALLOWED: [string, RegExp][] = [
  ['POST', /^search$/],
  ['POST', /^databases$/],
  ['GET', /^databases\/[\w-]+$/],
  ['PATCH', /^databases\/[\w-]+$/],
  ['GET', /^data_sources\/[\w-]+$/],
  ['PATCH', /^data_sources\/[\w-]+$/],
  ['POST', /^data_sources\/[\w-]+\/query$/],
  ['POST', /^pages$/],
  ['PATCH', /^pages\/[\w-]+$/],
]

export async function handle(request: Request, env: Env, fetchFn: Fetch = fetch, deps: Deps = {}): Promise<Response> {
  const url = new URL(request.url)
  const route = url.pathname.replace(/^\/api\/?/, '')
  const m = request.method
  try {
    if (route === 'auth/me' && m === 'GET') return await me(request, env)
    if (route === 'auth/login' && m === 'GET') return login(request, env)
    if (route === 'auth/callback' && m === 'GET') return await callback(request, env, fetchFn)
    if (route === 'auth/logout' && m === 'POST') return logout(request)
    if (route === 'sentences' && m === 'GET') return await sentences(request, fetchFn)
    if (route === 'check-sentence' && m === 'GET') return await checkerStatusRoute(request, env)
    if (route === 'check-sentence' && m === 'POST') return await sentenceCheckRoute(request, env, fetchFn, deps)
    if (route === 'speech' && m === 'GET') return await speechStatusRoute(request, env, deps)
    if (route === 'speech/audio' && m === 'GET') return await speechAudioRoute(request, env, fetchFn, deps)
    if (route.startsWith('notion/')) return await proxy(request, env, route.slice('notion/'.length), fetchFn)
    return json({ error: 'not_found' }, 404)
  } catch (e) {
    return json({ error: 'server_error', message: e instanceof Error ? e.message : String(e) }, 500)
  }
}

/* ---------- routes ---------- */

const configured = (env: Env) => !!(env.NOTION_CLIENT_ID && env.NOTION_CLIENT_SECRET && env.SESSION_SECRET)

async function me(request: Request, env: Env): Promise<Response> {
  if (!configured(env)) return json({ configured: false, connected: false })
  const s = await readSession(request, env)
  if (!s) return json({ configured: true, connected: false })
  return json({ configured: true, connected: true, workspace: s.workspace, user: s.user, connectedAt: s.connectedAt })
}

function redirectUri(request: Request, env: Env): string {
  return env.NOTION_REDIRECT_URI || `${new URL(request.url).origin}/api/auth/callback`
}

function login(request: Request, env: Env): Response {
  if (!configured(env)) return backToApp(request, 'error', 'not_configured')
  const state = randomId()
  const q = new URLSearchParams({
    client_id: env.NOTION_CLIENT_ID!,
    response_type: 'code',
    owner: 'user',
    redirect_uri: redirectUri(request, env),
    state,
  })
  const headers = new Headers({ Location: `${NOTION}/oauth/authorize?${q}`, 'Cache-Control': 'no-store' })
  headers.append('Set-Cookie', cookie(request, STATE_COOKIE, state, 600, '/api/auth'))
  return new Response(null, { status: 302, headers })
}

async function callback(request: Request, env: Env, fetchFn: Fetch): Promise<Response> {
  if (!configured(env)) return backToApp(request, 'error', 'not_configured')
  const url = new URL(request.url)
  const err = url.searchParams.get('error')
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const expected = parseCookies(request.headers.get('Cookie'))[STATE_COOKIE]
  if (err) return backToApp(request, 'error', err === 'access_denied' ? 'cancelled' : err, true)
  if (!code || !state || !expected || state !== expected) return backToApp(request, 'error', 'state', true)

  const res = await fetchFn(`${NOTION}/oauth/token`, {
    method: 'POST',
    headers: tokenHeaders(env),
    body: JSON.stringify({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(request, env) }),
  })
  if (!res.ok) return backToApp(request, 'error', 'token', true)
  const t = (await res.json()) as TokenResponse
  const session = sessionFromToken(t)
  const r = backToApp(request, 'connected', undefined, true)
  r.headers.append('Set-Cookie', cookie(request, SESSION_COOKIE, await seal(session, env.SESSION_SECRET!), SESSION_MAX_AGE, '/api'))
  return r
}

/** Sign out on this device. The Notion connection itself stays until removed in Notion's settings. */
function logout(request: Request): Response {
  if (!request.headers.get(CSRF_HEADER)) return json({ error: 'forbidden' }, 403)
  const r = json({ ok: true })
  r.headers.append('Set-Cookie', cookie(request, SESSION_COOKIE, '', 0, '/api'))
  return r
}

async function proxy(request: Request, env: Env, path: string, fetchFn: Fetch): Promise<Response> {
  if (!request.headers.get(CSRF_HEADER)) return json({ error: 'forbidden' }, 403)
  if (!configured(env)) return json({ error: 'not_configured' }, 503)
  if (!ALLOWED.some(([method, re]) => method === request.method && re.test(path))) return json({ error: 'not_allowed' }, 403)
  let session = await readSession(request, env)
  if (!session) return json({ error: 'signed_out' }, 401)

  const query = new URL(request.url).search
  const body = request.method === 'GET' ? undefined : await request.text()
  const call = (token: string) =>
    fetchFn(`${NOTION}/${path}${query}`, {
      method: request.method,
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body,
    })

  let res = await call(session.accessToken)
  let refreshed = false
  if (res.status === 401 && session.refreshToken) {
    const next = await refresh(session, env, fetchFn)
    if (next) {
      session = next
      refreshed = true
      res = await call(session.accessToken)
    }
  }
  if (res.status === 401) {
    const r = json({ error: 'signed_out' }, 401)
    r.headers.append('Set-Cookie', cookie(request, SESSION_COOKIE, '', 0, '/api'))
    return r
  }
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  const retry = res.headers.get('Retry-After')
  if (retry) headers.set('Retry-After', retry)
  if (refreshed) headers.append('Set-Cookie', cookie(request, SESSION_COOKIE, await seal(session, env.SESSION_SECRET!), SESSION_MAX_AGE, '/api'))
  return new Response(await res.text(), { status: res.status, headers })
}

/**
 * Example sentences for a word or phrase from Tatoeba (CC BY 2.0 FR), in Tatoeba's order of relevance.
 * Tatoeba does not allow calls from web pages, so the app asks through here.
 */
async function sentences(request: Request, fetchFn: Fetch): Promise<Response> {
  if (!request.headers.get(CSRF_HEADER)) return json({ error: 'forbidden' }, 403)
  const q = (new URL(request.url).searchParams.get('q') ?? '').replace(/["=]/g, '').trim()
  if (!q || q.length > 60) return json({ sentences: [] })
  // Tatoeba ranks the shortest sentences first ("Look at her."), so ask for ones long enough to show the phrase in use.
  const query = new URLSearchParams({ from: 'eng', query: `="${q}"`, orphans: 'no', unapproved: 'no', sort: 'relevance', word_count_min: '5', word_count_max: '14' })
  const res = await fetchFn(`https://tatoeba.org/en/api_v0/search?${query}`, { headers: { Accept: 'application/json', 'User-Agent': 'WordGarden/1.0 (family vocabulary app)' } })
  if (!res.ok) return json({ sentences: [] })
  const data = (await res.json()) as { results?: { id: number; text: string }[] }
  const words = (s: string) => s.split(/\s+/).length
  const out = (data.results ?? [])
    .filter(r => words(r.text) >= 5 && words(r.text) <= 14)
    .slice(0, 6)
    .map(r => ({ id: r.id, text: r.text }))
  return new Response(JSON.stringify({ sentences: out }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' } })
}

/**
 * The sentence checker and the natural voice can cost money. Anyone can sign in with their own Notion
 * account, so a session alone is not enough: the account's email must be in ALLOWED_EMAILS.
 */
async function allowedAccount(request: Request, env: Env): Promise<boolean> {
  if (!configured(env)) return false
  const email = (await readSession(request, env))?.user.email?.trim().toLowerCase()
  return !!email && allowedEmails(env).has(email)
}

/** The models of the AI keys that are set, the default first. */
const modelsOffered = (env: Env): ServerModel[] => modelsFor({ Gemini: env.GEMINI_API_KEY, Claude: env.ANTHROPIC_API_KEY })

/** The checker needs an AI key as well. */
async function checkerUsable(request: Request, env: Env): Promise<boolean> {
  return modelsOffered(env).length > 0 && (await allowedAccount(request, env))
}

/** Whether this account can use the checker, and the models it can choose from (shown only to allowed accounts). */
async function checkerStatusRoute(request: Request, env: Env): Promise<Response> {
  if (!(await checkerUsable(request, env))) return json({ available: false })
  const models = modelsOffered(env)
  // provider: the default model's AI, for older copies of the app that do not read the list.
  return json({ available: true, provider: models[0].provider, models: models.map(({ id, label, note }) => ({ id, label, note })) })
}

export const allowedEmails = (env: Env) => new Set((env.ALLOWED_EMAILS ?? '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean))

/** The checker for an offered model. One try each, so the answer comes before the app gives up. */
function checkerFor(model: ServerModel, env: Env, fetchFn: Fetch, deps: Deps): Checker {
  if (model.provider === 'Gemini') return geminiChecker(env.GEMINI_API_KEY!, fetchFn, model.id)
  return claudeChecker((deps.anthropic ?? (apiKey => new Anthropic({ apiKey, timeout: CHECK_TIMEOUT_MS, maxRetries: 0 })))(env.ANTHROPIC_API_KEY!), model.id)
}

/** The model the device asked for if it is offered, else the default. Only offered models are ever called. */
function modelAsked(env: Env, wanted: unknown): ServerModel {
  const model = pickModel(modelsOffered(env), wanted)!
  // The device's own string is not logged.
  if (wanted && wanted !== model.id) console.warn(`check-sentence: the chosen model is not offered; using ${model.id}`)
  return model
}

async function sentenceCheckRoute(request: Request, env: Env, fetchFn: Fetch, deps: Deps): Promise<Response> {
  if (!request.headers.get(CSRF_HEADER)) return json({ error: 'forbidden' }, 403)
  if (!(await checkerUsable(request, env))) return json({ error: 'signed_out' }, 401)
  let input: unknown
  try {
    input = await request.json()
  } catch {
    return json({ error: 'bad_request' }, 400)
  }
  if (!validateCheck(input as Partial<CheckInput>)) return json({ error: 'bad_request' }, 400)
  const model = modelAsked(env, (input as { model?: unknown }).model)
  try {
    const verdict = await checkSentence(input as CheckInput, checkerFor(model, env, fetchFn, deps))
    if (verdict) return json(verdict)
    console.warn(`check-sentence (${model.id}): no usable answer (blocked, cut off or unreadable)`)
    return json({ error: 'unavailable' }, 503)
  } catch (e) {
    // Overloaded, rate-limited, a wrong key or a retired model: the app then skips this question for today.
    // The answer is 503 whatever the reason; the log has the AI's own status (503 busy, 429 over a limit…).
    // Only the error message is logged, never the request or its headers.
    console.warn(`check-sentence failed (${model.id}):`, e instanceof Error ? e.message : 'error')
    return json({ error: 'unavailable' }, 503)
  }
}

/* ---------- natural voice ---------- */

/** The voice's store when the Google key and the store are set and the account is allowed; otherwise null. */
async function speechStoreFor(request: Request, env: Env): Promise<SpeechStore | null> {
  if (!env.GOOGLE_TTS_API_KEY || !env.SPEECH) return null
  return (await allowedAccount(request, env)) ? env.SPEECH : null
}

const nowFrom = (deps: Deps) => deps.now?.() ?? new Date()

/** Whether the natural voice can be used, and this month's characters (shown in Settings). */
async function speechStatusRoute(request: Request, env: Env, deps: Deps): Promise<Response> {
  const store = await speechStoreFor(request, env)
  if (!store) return json({ available: false } satisfies SpeechStatus)
  const used = await speechUsed(store, nowFrom(deps))
  return json({ available: used < FREE_CHARS_PER_MONTH, used, limit: FREE_CHARS_PER_MONTH } satisfies SpeechStatus)
}

/**
 * The MP3 for ?lang=en-US|en-GB&text=… (a GET, so the app's service worker can keep it). Any answer other
 * than 200 makes the app use its old voices: 429 at this month's limit, 503 when Google fails.
 */
async function speechAudioRoute(request: Request, env: Env, fetchFn: Fetch, deps: Deps): Promise<Response> {
  if (!request.headers.get(CSRF_HEADER)) return json({ error: 'forbidden' }, 403)
  const store = await speechStoreFor(request, env)
  if (!store) return json({ error: 'signed_out' }, 401)
  const q = new URL(request.url).searchParams
  const lang = q.get('lang')
  const text = cleanSpeech(q.get('text') ?? '')
  if (!isSpeechLang(lang) || !fitsSpeech(text)) return json({ error: 'bad_request' }, 400)
  const r = await speechAudio(text, lang, { store, synthesize: googleSpeech(env.GOOGLE_TTS_API_KEY!, fetchFn), now: nowFrom(deps) })
  if ('error' in r) return json({ error: r.error }, r.error === 'limit' ? 429 : 503)
  // The same text always gives the same sound (a new voice gets new addresses), so the browser may keep it.
  return new Response(r.audio, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=31536000, immutable' } })
}

/* ---------- tokens ---------- */

interface TokenResponse {
  access_token: string
  refresh_token?: string | null
  bot_id: string
  workspace_id: string
  workspace_name?: string | null
  workspace_icon?: string | null
  owner?: { type?: string; user?: { name?: string | null; avatar_url?: string | null; person?: { email?: string | null } } }
}

function tokenHeaders(env: Env): Record<string, string> {
  return {
    Authorization: `Basic ${btoa(`${env.NOTION_CLIENT_ID}:${env.NOTION_CLIENT_SECRET}`)}`,
    'Content-Type': 'application/json',
    'Notion-Version': NOTION_VERSION,
  }
}

export function sessionFromToken(t: TokenResponse, prev?: Session): Session {
  const u = t.owner?.user
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? prev?.refreshToken ?? null,
    botId: t.bot_id ?? prev?.botId ?? '',
    workspace: { id: t.workspace_id ?? prev?.workspace.id ?? '', name: t.workspace_name ?? prev?.workspace.name ?? null, icon: t.workspace_icon ?? prev?.workspace.icon ?? null },
    user: u ? { name: u.name ?? null, email: u.person?.email ?? null, avatar: u.avatar_url ?? null } : prev?.user ?? { name: null, email: null, avatar: null },
    connectedAt: prev?.connectedAt ?? new Date().toISOString(),
  }
}

async function refresh(s: Session, env: Env, fetchFn: Fetch): Promise<Session | null> {
  const res = await fetchFn(`${NOTION}/oauth/token`, {
    method: 'POST',
    headers: tokenHeaders(env),
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: s.refreshToken }),
  })
  if (!res.ok) return null
  return sessionFromToken((await res.json()) as TokenResponse, s)
}

/* ---------- cookies and encryption ---------- */

async function readSession(request: Request, env: Env): Promise<Session | null> {
  const raw = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE]
  return raw ? unseal<Session>(raw, env.SESSION_SECRET!) : null
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

function cookie(request: Request, name: string, value: string, maxAge: number, path: string): string {
  // Secure only on HTTPS, so sign-in also works on http://localhost during development.
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`
}

async function key(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function seal(data: unknown, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret), new TextEncoder().encode(JSON.stringify(data))))
  const all = new Uint8Array(iv.length + ct.length)
  all.set(iv)
  all.set(ct, iv.length)
  return toB64url(all)
}

export async function unseal<T>(token: string, secret: string): Promise<T | null> {
  try {
    const all = fromB64url(token)
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await key(secret), all.slice(12))
    return JSON.parse(new TextDecoder().decode(pt)) as T
  } catch {
    return null
  }
}

function toB64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(s: string): Uint8Array {
  return fromBase64(s.replace(/-/g, '+').replace(/_/g, '/'))
}

function randomId(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(18)))
}

/* ---------- responses ---------- */

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

/** Send the browser back to the app's Settings screen with the outcome in the address. */
function backToApp(request: Request, outcome: 'connected' | 'error', reason?: string, clearState = false): Response {
  const q = new URLSearchParams({ notion: outcome })
  if (reason) q.set('reason', reason)
  const headers = new Headers({ Location: `${new URL(request.url).origin}/?${q}#settings`, 'Cache-Control': 'no-store' })
  if (clearState) headers.append('Set-Cookie', cookie(request, STATE_COOKIE, '', 0, '/api/auth'))
  return new Response(null, { status: 302, headers })
}
