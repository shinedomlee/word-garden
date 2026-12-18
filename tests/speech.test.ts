import { describe, expect, it, vi } from 'vitest'
import { handle, seal, type Env, type Session } from '../server/api'
import { audioKey, buildSpeechRequest, FREE_CHARS_PER_MONTH, googleSpeech, KV_WRITE_GAP_MS, monthKey, speechAudio, type SpeechStore } from '../server/speech'
import { naturalVoice, sequencer, speechStatus, speechStatusText, speechUrl, textSources, wordSources, type Source } from '../src/lib/audio'
import { cleanSpeech, fitsSpeech, SPEECH_LIMIT, SPEECH_VERSION } from '../src/lib/shared'
import { fromBase64 } from '../server/base64'

/* ---------- fakes ---------- */

/** An in-memory stand-in for the Cloudflare KV namespace. */
function memoryStore(failPut: (key: string) => boolean = () => false) {
  const data = new Map<string, string | ArrayBuffer>()
  const store = {
    async get(key: string) {
      return data.get(key) ?? null
    },
    async put(key: string, value: string | ArrayBuffer) {
      if (failPut(key)) throw new Error('KV put failed')
      data.set(key, value)
    },
  } as unknown as SpeechStore
  return { store, data }
}

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 1, 2, 3])
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

/** Google's text:synthesize, answering with `status` and `body`. */
function fakeGoogle(status = 200, body: unknown = { audioContent: b64(MP3) }) {
  const sent: { url: string; init: RequestInit; body: { input: { text: string }; voice: { languageCode: string; name: string } } }[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, init, body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchFn, sent }
}

const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer())
const NOW = new Date('2026-12-03T10:00:00Z')

/* ---------- server ---------- */

describe('the Google voice request', () => {
  it('asks Chirp 3 HD for an MP3 in the chosen accent', () => {
    expect(buildSpeechRequest('glimpse', 'en-US')).toEqual({
      url: 'https://texttospeech.googleapis.com/v1/text:synthesize',
      body: { input: { text: 'glimpse' }, voice: { languageCode: 'en-US', name: 'en-US-Chirp3-HD-Kore' }, audioConfig: { audioEncoding: 'MP3' } },
    })
    expect(buildSpeechRequest('colour', 'en-GB').body.voice).toEqual({ languageCode: 'en-GB', name: 'en-GB-Chirp3-HD-Kore' })
  })

  it('sends the key in a header, never in the address, and returns the sound', async () => {
    const { fetchFn, sent } = fakeGoogle()
    const audio = await googleSpeech('g-tts-key', fetchFn)('glimpse', 'en-US')
    expect(new Uint8Array(audio)).toEqual(MP3)
    expect(sent[0].url).not.toContain('g-tts-key')
    expect((sent[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('g-tts-key')
    expect(sent[0].init.method).toBe('POST')
    expect(sent[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it('review: decodes a large sound quickly, with a plain loop (the free plan allows 10 ms of CPU)', () => {
    const big = new Uint8Array(100_000).map((_, i) => (i * 7) % 256)
    const text = b64(big)
    const t0 = performance.now()
    for (let i = 0; i < 10; i++) fromBase64(text)
    expect(fromBase64(text)).toEqual(big)
    expect((performance.now() - t0) / 10).toBeLessThan(10)
  })

  it('throws when Google refuses or sends no sound', async () => {
    await expect(googleSpeech('k', fakeGoogle(403, { error: { status: 'PERMISSION_DENIED' } }).fetchFn)('glimpse', 'en-US')).rejects.toThrow('403')
    await expect(googleSpeech('k', fakeGoogle(200, {}).fetchFn)('glimpse', 'en-US')).rejects.toThrow()
  })
})

describe('making each sound once, within the free characters', () => {
  const pauses: number[] = []
  const pause = async (ms: number) => { pauses.push(ms) }
  const deps = (store: SpeechStore, synthesize = vi.fn(async () => MP3.slice().buffer as ArrayBuffer), limit = FREE_CHARS_PER_MONTH, now = NOW) => ({ store, synthesize, now, limit, pause })

  it('keeps 100,000 characters below Google’s free million a month', () => {
    expect(FREE_CHARS_PER_MONTH).toBe(900_000)
  })

  it('review: counts by Google’s billing month, in Pacific time (winter and summer)', () => {
    expect(monthKey(new Date('2027-01-01T07:59:00Z'))).toBe('chars:2026-12')
    expect(monthKey(new Date('2027-01-01T08:00:00Z'))).toBe('chars:2027-01')
    expect(monthKey(new Date('2026-07-01T06:59:00Z'))).toBe('chars:2026-06')
    expect(monthKey(new Date('2026-07-01T07:00:00Z'))).toBe('chars:2026-07')
  })

  it('gives each text, accent and voice version its own address', async () => {
    expect(await audioKey('glimpse', 'en-US')).toBe(await audioKey('glimpse', 'en-US'))
    expect(await audioKey('glimpse', 'en-US')).not.toBe(await audioKey('glimpse', 'en-GB'))
    expect(await audioKey('glimpse', 'en-US')).not.toBe(await audioKey('glimpses', 'en-US'))
    expect(await audioKey('glimpse', 'en-US')).toContain(`v${SPEECH_VERSION}:en-US:`)
  })

  it('asks Google once per text and counts its characters', async () => {
    const { store, data } = memoryStore()
    const d = deps(store)
    const first = await speechAudio('glimpse', 'en-US', d)
    expect('audio' in first && new Uint8Array(first.audio)).toEqual(MP3)
    const again = await speechAudio('glimpse', 'en-US', d)
    expect('audio' in again && new Uint8Array(again.audio)).toEqual(MP3)
    expect(d.synthesize).toHaveBeenCalledTimes(1)
    expect(data.get('chars:2026-12')).toBe('7')
    await speechAudio('glimpse', 'en-GB', d)
    expect(d.synthesize).toHaveBeenCalledTimes(2)
    expect(data.get('chars:2026-12')).toBe('14')
  })

  it('stops making new sounds at the limit, but kept sounds still play', async () => {
    const { store } = memoryStore()
    const d = deps(store, undefined, 10)
    expect(await speechAudio('glimpse', 'en-US', d)).toHaveProperty('audio')
    expect(await speechAudio('look at', 'en-US', d)).toEqual({ error: 'limit' })
    expect(d.synthesize).toHaveBeenCalledTimes(1)
    expect(await speechAudio('glimpse', 'en-US', d)).toHaveProperty('audio')
    // A new month starts a new count.
    expect(await speechAudio('look at', 'en-US', { ...d, now: new Date('2027-01-01T12:00:00Z') })).toHaveProperty('audio')
  })

  it('counts the characters even when Google fails, and keeps nothing', async () => {
    const { store, data } = memoryStore()
    const d = deps(store, vi.fn(async () => { throw new Error('Text-to-Speech answered 503') }))
    expect(await speechAudio('glimpse', 'en-US', d)).toEqual({ error: 'unavailable' })
    expect(data.get('chars:2026-12')).toBe('7')
    expect([...data.keys()]).toEqual(['chars:2026-12'])
  })

  it('does not ask Google when the count cannot be saved, even a second later', async () => {
    const { store } = memoryStore(key => key.startsWith('chars:'))
    const d = deps(store)
    expect(await speechAudio('glimpse', 'en-US', d)).toEqual({ error: 'unavailable' })
    expect(d.synthesize).not.toHaveBeenCalled()
  })

  it('review: when KV refuses a second write to the count within a second, tries again a second later', async () => {
    let refused = 0
    const { store, data } = memoryStore(key => key.startsWith('chars:') && data.has(key) && refused++ === 0)
    const d = deps(store)
    pauses.length = 0
    expect(await speechAudio('glimpse', 'en-US', d)).toHaveProperty('audio')
    expect(await speechAudio('a herd of', 'en-US', d)).toHaveProperty('audio')
    expect(pauses).toEqual([KV_WRITE_GAP_MS])
    expect(data.get('chars:2026-12')).toBe('16')
  })

  it('review: a store that cannot be read makes nothing, and does not ask Google', async () => {
    const { store } = memoryStore(() => true)
    const broken = { ...store, get: async () => { throw new Error('KV get failed') } } as unknown as SpeechStore
    const d = deps(broken)
    expect(await speechAudio('glimpse', 'en-US', d)).toEqual({ error: 'unavailable' })
    expect(d.synthesize).not.toHaveBeenCalled()
  })

  it('still plays a new sound when keeping it fails', async () => {
    const { store } = memoryStore(key => key.startsWith('audio:'))
    expect(await speechAudio('glimpse', 'en-US', deps(store))).toHaveProperty('audio')
  })

  it('concurrency: sounds asked for at the same time never pass the limit together', async () => {
    const { store, data } = memoryStore()
    const d = deps(store, undefined, 20)
    const texts = ['glimpse', 'look at', 'curious', 'herd of', 'mouse!!']
    const results = await Promise.all(texts.map(t => speechAudio(t, 'en-US', d)))
    expect(results.filter(r => 'audio' in r)).toHaveLength(2)
    expect(results.filter(r => 'error' in r && r.error === 'limit')).toHaveLength(3)
    expect(d.synthesize).toHaveBeenCalledTimes(2)
    expect(data.get('chars:2026-12')).toBe('14')
  })
})

describe('the /api/speech routes', () => {
  const session: Session = { accessToken: 'a', refreshToken: null, botId: 'b', workspace: { id: 'w', name: null, icon: null }, user: { name: null, email: 'parent@example.test', avatar: null }, connectedAt: '' }
  const base: Env = { NOTION_CLIENT_ID: 'c', NOTION_CLIENT_SECRET: 's', SESSION_SECRET: 'test secret for speech', GOOGLE_TTS_API_KEY: 'g-tts', ALLOWED_EMAILS: 'parent@example.test' }
  const signedIn = async (email: string | null = 'parent@example.test') => `wg_session=${await seal({ ...session, user: { ...session.user, email } }, base.SESSION_SECRET!)}`
  const deps = { now: () => NOW }
  const status = async (env: Env, cookie?: string) =>
    (await handle(new Request('https://x.test/api/speech', { headers: cookie ? { Cookie: cookie } : {} }), env, fakeGoogle().fetchFn, deps)).json()
  const audio = (env: Env, query: string, opts: { cookie?: string; csrf?: boolean } = {}, google = fakeGoogle()) =>
    handle(new Request(`https://x.test/api/speech/audio?${query}`, { headers: { ...(opts.csrf === false ? {} : { 'x-word-garden': '1' }), ...(opts.cookie ? { Cookie: opts.cookie } : {}) } }), env, google.fetchFn, deps)

  it('says whether the natural voice can be used, with this month’s characters', async () => {
    const env = { ...base, SPEECH: memoryStore().store }
    const cookie = await signedIn()
    expect(await status(env, cookie)).toEqual({ available: true, used: 0, limit: FREE_CHARS_PER_MONTH })
    expect(await status(env)).toEqual({ available: false })
    expect(await status(env, await signedIn('stranger@example.test'))).toEqual({ available: false })
    expect(await status({ ...env, GOOGLE_TTS_API_KEY: undefined }, cookie)).toEqual({ available: false })
    expect(await status({ ...base }, cookie)).toEqual({ available: false })
    await audio(env, 'lang=en-US&text=glimpse', { cookie })
    expect(await status(env, cookie)).toEqual({ available: true, used: 7, limit: FREE_CHARS_PER_MONTH })
  })

  it('says when this month’s free characters are used up', async () => {
    const { store, data } = memoryStore()
    data.set('chars:2026-12', String(FREE_CHARS_PER_MONTH))
    expect(await status({ ...base, SPEECH: store }, await signedIn())).toEqual({ available: false, used: FREE_CHARS_PER_MONTH, limit: FREE_CHARS_PER_MONTH })
  })

  it('sends the sound for a signed-in family member, kept by the browser', async () => {
    const env = { ...base, SPEECH: memoryStore().store }
    const google = fakeGoogle()
    const r = await audio(env, `v=${SPEECH_VERSION}&lang=en-GB&text=+look+++at+`, { cookie: await signedIn() }, google)
    expect(r.status).toBe(200)
    expect(r.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(r.headers.get('Cache-Control')).toContain('max-age=31536000')
    expect(await bytes(r)).toEqual(MP3)
    expect(google.sent[0].body.input.text).toBe('look at')
    expect(google.sent[0].body.voice.languageCode).toBe('en-GB')
  })

  it('refuses other sites, other accounts and odd requests without asking Google', async () => {
    const env = { ...base, SPEECH: memoryStore().store }
    const google = fakeGoogle()
    const cookie = await signedIn()
    expect((await audio(env, 'lang=en-US&text=glimpse', { cookie, csrf: false }, google)).status).toBe(403)
    expect((await audio(env, 'lang=en-US&text=glimpse', {}, google)).status).toBe(401)
    expect((await audio(env, 'lang=en-US&text=glimpse', { cookie: await signedIn('stranger@example.test') }, google)).status).toBe(401)
    expect((await audio({ ...base }, 'lang=en-US&text=glimpse', { cookie }, google)).status).toBe(401)
    expect((await audio(env, 'lang=fr-FR&text=glimpse', { cookie }, google)).status).toBe(400)
    expect((await audio(env, 'lang=en-US&text=+++', { cookie }, google)).status).toBe(400)
    expect((await audio(env, `lang=en-US&text=${'a'.repeat(SPEECH_LIMIT + 1)}`, { cookie }, google)).status).toBe(400)
    expect(google.sent).toHaveLength(0)
  })

  it('answers 429 at the limit and 503 when Google fails, so the app uses its old voices', async () => {
    const { store, data } = memoryStore()
    const cookie = await signedIn()
    data.set('chars:2026-12', String(FREE_CHARS_PER_MONTH - 3))
    const r = await audio({ ...base, SPEECH: store }, 'lang=en-US&text=glimpse', { cookie })
    expect(r.status).toBe(429)
    expect(r.headers.get('Content-Type')).toContain('application/json')
    expect((await audio({ ...base, SPEECH: memoryStore().store }, 'lang=en-US&text=glimpse', { cookie }, fakeGoogle(500, {}))).status).toBe(503)
  })
})

/* ---------- app ---------- */

describe('texts for the natural voice', () => {
  it('tidies spaces, so the same text always has the same address', () => {
    expect(cleanSpeech('  look \n  at  ')).toBe('look at')
    expect(fitsSpeech('a'.repeat(SPEECH_LIMIT))).toBe(true)
    expect(fitsSpeech('a'.repeat(SPEECH_LIMIT + 1))).toBe(false)
    expect(fitsSpeech('   ')).toBe(false)
    expect(speechUrl(' look  at ', 'en-GB')).toBe(`/api/speech/audio?v=${SPEECH_VERSION}&lang=en-GB&text=look+at`)
  })
})

describe('the natural voice in the app', () => {
  const audioReply = () => new Response(new Blob([MP3], { type: 'audio/mpeg' }), { headers: { 'Content-Type': 'audio/mpeg' } })
  const setup = (reply: () => Response | Promise<Response>, keptUrls: string[] = []) => {
    let t = 0
    const asked: { url: string; init?: RequestInit }[] = []
    const fetchFn = (async (url: string, init?: RequestInit) => {
      asked.push({ url, init })
      return reply()
    }) as unknown as typeof fetch
    const kept = async (url: string) => (keptUrls.includes(url) ? audioReply() : undefined)
    const voice = naturalVoice(fetchFn, { now: () => t, backoffMs: 1000, kept })
    return { voice, asked, later: (ms: number) => { t += ms } }
  }

  it('fetches the sound from the server with the app header', async () => {
    const { voice, asked } = setup(audioReply)
    const blob = await voice.get('glimpse', 'en-US')
    expect(blob && new Uint8Array(await blob.arrayBuffer())).toEqual(MP3)
    expect(asked[0].url).toBe(speechUrl('glimpse', 'en-US'))
    expect((asked[0].init?.headers as Record<string, string>)['x-word-garden']).toBe('1')
  })

  it('after a failed answer, rests a while before asking again', async () => {
    const { voice, asked, later } = setup(() => new Response(JSON.stringify({ error: 'limit' }), { status: 429, headers: { 'Content-Type': 'application/json' } }))
    expect(await voice.get('glimpse', 'en-US')).toBeNull()
    expect(await voice.get('curious', 'en-US')).toBeNull()
    expect(asked).toHaveLength(1)
    later(1000)
    expect(await voice.get('curious', 'en-US')).toBeNull()
    expect(asked).toHaveLength(2)
  })

  it('treats no network, or an answer that is not a sound, as a failure', async () => {
    const offline = setup(() => { throw new TypeError('Failed to fetch') })
    expect(await offline.voice.get('glimpse', 'en-US')).toBeNull()
    expect(await offline.voice.get('glimpse', 'en-US')).toBeNull()
    expect(offline.asked).toHaveLength(1)
    const html = setup(() => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))
    expect(await html.voice.get('glimpse', 'en-US')).toBeNull()
  })

  it('review: while resting from the server, sounds already kept on the device still play', async () => {
    const { voice, asked } = setup(() => { throw new TypeError('Failed to fetch') }, [speechUrl('glimpse', 'en-US')])
    expect(await voice.get('a new sentence.', 'en-US')).toBeNull()
    const kept = await voice.get('glimpse', 'en-US')
    expect(kept && new Uint8Array(await kept.arrayBuffer())).toEqual(MP3)
    expect(await voice.get('curious', 'en-US')).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('does not ask for a text too long for the server, and that is no reason to rest', async () => {
    const { voice, asked } = setup(audioReply)
    expect(await voice.get('a'.repeat(SPEECH_LIMIT + 1), 'en-US')).toBeNull()
    expect(asked).toHaveLength(0)
    expect(await voice.get('glimpse', 'en-US')).not.toBeNull()
  })
})

describe('which sounds a word or sentence tries, best first', () => {
  const us = 'https://api.dictionaryapi.dev/media/pronunciations/en/glimpse-us.mp3'
  const uk = 'https://api.dictionaryapi.dev/media/pronunciations/en/glimpse-uk.mp3'

  it('natural voice, then the dictionary recording in the right accent, then the device voice', () => {
    expect(wordSources({ word: 'glimpse', audioUrl: us }, 'en-US')).toEqual([
      { kind: 'natural', text: 'glimpse' },
      { kind: 'recording', url: us },
      { kind: 'device', text: 'glimpse' },
    ])
    expect(wordSources({ word: 'glimpse', audioUrl: uk }, 'en-US')).toEqual([{ kind: 'natural', text: 'glimpse' }, { kind: 'device', text: 'glimpse' }])
    expect(wordSources({ word: 'glimpse', audioUrl: uk }, 'en-GB')).toContainEqual({ kind: 'recording', url: uk })
    expect(wordSources({ word: 'look at', audioUrl: '' }, 'en-US')).toEqual([{ kind: 'natural', text: 'look at' }, { kind: 'device', text: 'look at' }])
    expect(textSources('I got a glimpse of the moon.')).toEqual([{ kind: 'natural', text: 'I got a glimpse of the moon.' }, { kind: 'device', text: 'I got a glimpse of the moon.' }])
  })
})

describe('playing one sound at a time', () => {
  it('tries each source in order and stops at the first that plays', async () => {
    const tried: string[] = []
    const { play } = sequencer(async (s: Source) => { tried.push(s.kind); return s.kind === 'recording' }, () => undefined)
    await play([{ kind: 'natural', text: 'glimpse' }, { kind: 'recording', url: 'u' }, { kind: 'device', text: 'glimpse' }], false)
    expect(tried).toEqual(['natural', 'recording'])
  })

  it('concurrency: a newer sound stops an older one that is still loading, without its fallbacks', async () => {
    const tried: string[] = []
    let finishA: (played: boolean) => void = () => undefined
    let stops = 0
    const { play } = sequencer(async (s: Source) => {
      const text = 'text' in s ? s.text : s.url
      tried.push(`${s.kind}:${text}`)
      if (s.kind === 'natural' && text === 'A') return new Promise<boolean>(r => { finishA = r })
      return s.kind === 'natural'
    }, () => { stops++ })
    const a = play(textSources('A'), false)
    const b = play(textSources('B'), false)
    finishA(false)
    await Promise.all([a, b])
    expect(tried).toEqual(['natural:A', 'natural:B'])
    expect(stops).toBe(2)
  })

  it('tells the source whether it is still the latest, so a late sound is not played', async () => {
    const seen: boolean[] = []
    let finishA: () => void = () => undefined
    const { play } = sequencer(async (s, _slow, current) => {
      if ('text' in s && s.text === 'A') await new Promise<void>(r => { finishA = r })
      seen.push(current())
      return true
    }, () => undefined)
    const a = play(textSources('A'), false)
    const b = play(textSources('B'), false)
    finishA()
    await Promise.all([a, b])
    expect(seen).toEqual([true, false])
  })

  it('review: moving to the next card drops a sound still loading, and silences the old one', async () => {
    const tried: string[] = []
    let finish: (played: boolean) => void = () => undefined
    let silenced = 0
    const voice = sequencer(async (s, _slow, current) => {
      tried.push(s.kind)
      if (s.kind === 'natural') return new Promise<boolean>(r => { finish = r })
      return current()
    }, () => { silenced++ })
    const pending = voice.play(textSources('glimpse'), false)
    voice.stop()
    finish(false)
    await pending
    expect(tried).toEqual(['natural'])
    expect(silenced).toBe(2)
  })
})

describe('what Settings says about the natural voice', () => {
  it('asks the server, and treats no answer as unreachable', async () => {
    const reply = (body: unknown, status = 200, type = 'application/json') => (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type } })) as unknown as typeof fetch
    expect(await speechStatus(reply({ available: true, used: 7, limit: 900_000 }))).toEqual({ available: true, used: 7, limit: 900_000 })
    expect(await speechStatus(reply({ available: false }))).toEqual({ available: false })
    expect(await speechStatus(reply({}, 502))).toBeNull()
    expect(await speechStatus(reply('x', 200, 'text/html'))).toBeNull()
    expect(await speechStatus((async () => { throw new TypeError('offline') }) as unknown as typeof fetch)).toBeNull()
  })

  it('explains each case', () => {
    expect(speechStatusText(undefined, 'signed_in')).toMatch(/Checking/)
    expect(speechStatusText({ available: true, used: 12_345, limit: 900_000 }, 'signed_in')).toMatch(/Google.*12,345 of 900,000/)
    expect(speechStatusText({ available: false, used: 900_000, limit: 900_000 }, 'signed_in')).toMatch(/used up/)
    expect(speechStatusText(null, 'signed_in')).toMatch(/can't be reached/)
    expect(speechStatusText({ available: false }, 'signed_out')).toMatch(/Connect Notion/)
    expect(speechStatusText({ available: false }, 'signed_in')).toMatch(/GOOGLE_TTS_API_KEY/)
  })
})
