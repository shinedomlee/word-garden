import { describe, expect, it } from 'vitest'
import { handle, NOTION_VERSION, seal, unseal, type Env, type Session } from '../server/api'

const env: Env = { NOTION_CLIENT_ID: 'client-1', NOTION_CLIENT_SECRET: 'secret-1', SESSION_SECRET: 'a long random test secret' }
const SITE = 'https://word-garden.pages.dev'

const session: Session = {
  accessToken: 'ntn_old',
  refreshToken: 'nrt_1',
  botId: 'bot-1',
  workspace: { id: 'ws-1', name: 'Home', icon: '🏡' },
  user: { name: 'Pat', email: 'pat@example.com', avatar: null },
  connectedAt: '2026-11-27T00:00:00.000Z',
}

const cookiesOf = (r: Response) => r.headers.getSetCookie()
const cookieValue = (r: Response, name: string) => cookiesOf(r).find(c => c.startsWith(`${name}=`))?.split(';')[0].slice(name.length + 1)
const req = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  new Request(`${SITE}${path}`, { ...init, headers: { ...(init.cookie ? { Cookie: init.cookie } : {}), ...(init.headers as Record<string, string>) } })

describe('sign-in', () => {
  it('reports when Notion keys are missing', async () => {
    const r = await handle(req('/api/auth/me'), {})
    expect(await r.json()).toEqual({ configured: false, connected: false })
  })

  it('sends the browser to Notion with a state value it remembers', async () => {
    const r = await handle(req('/api/auth/login'), env)
    expect(r.status).toBe(302)
    const to = new URL(r.headers.get('Location')!)
    expect(to.origin + to.pathname).toBe('https://api.notion.com/v1/oauth/authorize')
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: 'client-1', response_type: 'code', owner: 'user', redirect_uri: `${SITE}/api/auth/callback` })
    expect(cookieValue(r, 'wg_oauth_state')).toBe(to.searchParams.get('state'))
    expect(cookiesOf(r)[0]).toContain('HttpOnly')
    expect(cookiesOf(r)[0]).toContain('Secure')
  })

  it('refuses a callback whose state does not match', async () => {
    const r = await handle(req('/api/auth/callback?code=c&state=evil', { cookie: 'wg_oauth_state=good' }), env, () => { throw new Error('must not call Notion') })
    expect(r.headers.get('Location')).toBe(`${SITE}/?notion=error&reason=state#settings`)
  })

  it('exchanges the code, stores the session in an encrypted cookie, and reports the account', async () => {
    let sent: { url: string; auth: string | null; body: unknown } | null = null
    const fakeNotion = (async (url: string, init: RequestInit) => {
      sent = { url, auth: new Headers(init.headers).get('Authorization'), body: JSON.parse(init.body as string) }
      return Response.json({ access_token: 'ntn_1', refresh_token: 'nrt_1', bot_id: 'b', workspace_id: 'ws-1', workspace_name: 'Home', workspace_icon: null, owner: { type: 'user', user: { name: 'Pat', avatar_url: null, person: { email: 'pat@example.com' } } } })
    }) as unknown as typeof fetch
    const r = await handle(req('/api/auth/callback?code=abc&state=s1', { cookie: 'wg_oauth_state=s1' }), env, fakeNotion)
    expect(r.headers.get('Location')).toBe(`${SITE}/?notion=connected#settings`)
    expect(sent!.url).toBe('https://api.notion.com/v1/oauth/token')
    expect(sent!.auth).toBe(`Basic ${btoa('client-1:secret-1')}`)
    expect(sent!.body).toEqual({ grant_type: 'authorization_code', code: 'abc', redirect_uri: `${SITE}/api/auth/callback` })
    const value = cookieValue(r, 'wg_session')!
    expect(value).not.toContain('ntn_1')
    expect((await unseal<Session>(value, env.SESSION_SECRET!))!.accessToken).toBe('ntn_1')

    const me = await handle(req('/api/auth/me', { cookie: `wg_session=${value}` }), env)
    expect(await me.json()).toMatchObject({ configured: true, connected: true, workspace: { name: 'Home' }, user: { name: 'Pat' } })
  })

  it('does not accept a cookie sealed with another secret', async () => {
    const forged = await seal(session, 'some other secret')
    const me = await handle(req('/api/auth/me', { cookie: `wg_session=${forged}` }), env)
    expect(await me.json()).toEqual({ configured: true, connected: false })
  })
})

describe('Notion proxy', () => {
  const csrf = { 'x-word-garden': '1' }

  it('needs the app header, a session and an allowed endpoint', async () => {
    const cookie = `wg_session=${await seal(session, env.SESSION_SECRET!)}`
    expect((await handle(req('/api/notion/search', { method: 'POST', cookie }), env)).status).toBe(403)
    expect((await handle(req('/api/notion/search', { method: 'POST', headers: csrf }), env)).status).toBe(401)
    expect((await handle(req('/api/notion/users', { method: 'GET', headers: csrf, cookie }), env)).status).toBe(403)
    expect((await handle(req('/api/notion/pages/abc', { method: 'GET', headers: csrf, cookie }), env)).status).toBe(403)
  })

  it('forwards with the token and Notion version, and refreshes an expired token once', async () => {
    const cookie = `wg_session=${await seal(session, env.SESSION_SECRET!)}`
    const seen: string[] = []
    const fakeNotion = (async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers)
      if (url.endsWith('/oauth/token')) {
        seen.push(`refresh ${JSON.parse(init.body as string).refresh_token}`)
        return Response.json({ access_token: 'ntn_new', refresh_token: 'nrt_2', bot_id: 'bot-1', workspace_id: 'ws-1' })
      }
      seen.push(`${init.method} ${url} ${h.get('Authorization')} ${h.get('Notion-Version')} ${init.body}`)
      return h.get('Authorization') === 'Bearer ntn_old' ? Response.json({ code: 'unauthorized' }, { status: 401 }) : Response.json({ results: [] })
    }) as unknown as typeof fetch
    const r = await handle(req('/api/notion/data_sources/ds-1/query', { method: 'POST', headers: csrf, cookie, body: '{"page_size":100}' }), env, fakeNotion)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ results: [] })
    expect(seen).toEqual([
      `POST https://api.notion.com/v1/data_sources/ds-1/query Bearer ntn_old ${NOTION_VERSION} {"page_size":100}`,
      'refresh nrt_1',
      `POST https://api.notion.com/v1/data_sources/ds-1/query Bearer ntn_new ${NOTION_VERSION} {"page_size":100}`,
    ])
    const next = await unseal<Session>(cookieValue(r, 'wg_session')!, env.SESSION_SECRET!)
    expect(next).toMatchObject({ accessToken: 'ntn_new', refreshToken: 'nrt_2', user: { name: 'Pat' }, workspace: { name: 'Home' } })
  })

  it('signs out when Notion refuses the token and it cannot be refreshed', async () => {
    const cookie = `wg_session=${await seal({ ...session, refreshToken: null }, env.SESSION_SECRET!)}`
    const fakeNotion = (async () => Response.json({ code: 'unauthorized' }, { status: 401 })) as unknown as typeof fetch
    const r = await handle(req('/api/notion/pages', { method: 'POST', headers: csrf, cookie, body: '{}' }), env, fakeNotion)
    expect(r.status).toBe(401)
    expect(await r.json()).toEqual({ error: 'signed_out' })
    expect(cookiesOf(r).some(c => c.startsWith('wg_session=;') && c.includes('Max-Age=0'))).toBe(true)
  })

  it('passes Retry-After through so the app can slow down', async () => {
    const cookie = `wg_session=${await seal(session, env.SESSION_SECRET!)}`
    const fakeNotion = (async () => new Response('{"code":"rate_limited"}', { status: 429, headers: { 'Retry-After': '2' } })) as unknown as typeof fetch
    const r = await handle(req('/api/notion/search', { method: 'POST', headers: csrf, cookie, body: '{}' }), env, fakeNotion)
    expect(r.status).toBe(429)
    expect(r.headers.get('Retry-After')).toBe('2')
  })
})
