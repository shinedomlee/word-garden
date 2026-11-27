/**
 * Word Garden's small server: Notion sign-in (OAuth) and a narrow proxy to the Notion API.
 *
 * It runs as a Cloudflare Pages Function (functions/api/[[route]].ts). The Notion token never reaches
 * the browser: it lives in an encrypted, HttpOnly cookie, and the browser calls /api/notion/... instead
 * of api.notion.com (which does not allow browser calls anyway).
 */

export interface Env {
  NOTION_CLIENT_ID?: string
  NOTION_CLIENT_SECRET?: string
  /** Any long random string. Used to encrypt the session cookie. */
  SESSION_SECRET?: string
  /** Optional. Defaults to <site>/api/auth/callback. Must match a redirect URI in the Notion integration. */
  NOTION_REDIRECT_URI?: string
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
export const CSRF_HEADER = 'x-word-garden'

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

export async function handle(request: Request, env: Env, fetchFn: Fetch = fetch): Promise<Response> {
  const url = new URL(request.url)
  const route = url.pathname.replace(/^\/api\/?/, '')
  const m = request.method
  try {
    if (route === 'auth/me' && m === 'GET') return await me(request, env)
    if (route === 'auth/login' && m === 'GET') return login(request, env)
    if (route === 'auth/callback' && m === 'GET') return await callback(request, env, fetchFn)
    if (route === 'auth/logout' && m === 'POST') return logout(request)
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
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(bin, c => c.charCodeAt(0))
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
