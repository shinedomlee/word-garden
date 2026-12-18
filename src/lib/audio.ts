import type { ServerState } from './notion'
import { APP_HEADER, cleanSpeech, fitsSpeech, isJsonResponse, SPEECH_VERSION, timeout, type SpeechLang, type SpeechStatus } from './shared'
import type { Word } from './types'

/*
 * Sounds for words, phrases and sentences, best first:
 * 1. the natural voice: Google Text-to-Speech through the server, which makes each text once (the service
 *    worker then keeps it on the device, so it also plays offline);
 * 2. the dictionary's recording of the word, in the chosen accent;
 * 3. the device's own voice (Web Speech).
 * Which sources to try, their addresses and the Settings text are pure; the playing is at the bottom.
 */

/* ---------- which sounds to try ---------- */

export type Source = { kind: 'natural' | 'device'; text: string } | { kind: 'recording'; url: string }

/** The dictionary recording, if it fits the accent: a UK recording is not played for American English. */
function recordingFor(word: Pick<Word, 'audioUrl'>, lang: SpeechLang): string | null {
  if (!word.audioUrl) return null
  return lang === 'en-US' && /-uk\.mp3$/i.test(word.audioUrl) ? null : word.audioUrl
}

export function wordSources(word: Pick<Word, 'word' | 'audioUrl'>, lang: SpeechLang): Source[] {
  const url = recordingFor(word, lang)
  return [{ kind: 'natural', text: word.word }, ...(url ? [{ kind: 'recording' as const, url }] : []), { kind: 'device', text: word.word }]
}

export const textSources = (text: string): Source[] => [{ kind: 'natural', text }, { kind: 'device', text }]

/** The server address of a text's sound. The same text always gets the same address, which the service worker keeps. */
export const speechUrl = (text: string, lang: SpeechLang) =>
  `/api/speech/audio?${new URLSearchParams({ v: String(SPEECH_VERSION), lang, text: cleanSpeech(text) })}`

/* ---------- the natural voice ---------- */

/** After a failed sound, the natural voice rests this long, so the next words play at once with the old voices. */
export const SPEECH_REST_MS = 5 * 60_000
/** Longer than the server can take (Google's 4 s, a second try at saving the count, KV), so a sound being made is not given up. */
export const SPEECH_WAIT_MS = 6000

/** Sounds the service worker has kept (Cache Storage), read straight from the page. Undefined where there is none (plain http). */
const keptSound = async (url: string): Promise<Response | undefined> => (typeof caches === 'undefined' ? undefined : caches.match(url))

const soundIn = async (r: Response | undefined): Promise<Blob | null> =>
  r?.ok && (r.headers.get('Content-Type') ?? '').startsWith('audio/') ? r.blob() : null

/**
 * Fetches natural-voice sounds from the server. Any failure (offline, signed out, not set up, this month's
 * free characters used up, Google down) gives null and a rest from the server. While resting, sounds
 * already kept on the device still play.
 */
export function naturalVoice(fetchFn: typeof fetch, opts: { now?: () => number; backoffMs?: number; waitMs?: number; kept?: (url: string) => Promise<Response | undefined> } = {}) {
  const { now = Date.now, backoffMs = SPEECH_REST_MS, waitMs = SPEECH_WAIT_MS, kept = keptSound } = opts
  let restUntil = 0
  return {
    async get(text: string, lang: SpeechLang): Promise<Blob | null> {
      if (!fitsSpeech(text)) return null
      const url = speechUrl(text, lang)
      if (now() < restUntil) return soundIn(await kept(url).catch(() => undefined))
      try {
        const sound = await soundIn(await fetchFn(url, { headers: { [APP_HEADER]: '1' }, signal: timeout(waitMs) }))
        if (sound) return sound
      } catch {
        // offline or too slow
      }
      restUntil = now() + backoffMs
      return null
    },
  }
}

/** Whether the natural voice is on for this device's Notion account. Null when the server cannot be reached. */
export async function speechStatus(fetchFn: typeof fetch = (...a) => fetch(...a), ms = 6000): Promise<SpeechStatus | null> {
  try {
    const r = await fetchFn('/api/speech', { cache: 'no-store', signal: timeout(ms) })
    if (!r.ok || !isJsonResponse(r)) return null
    const v = (await r.json()) as Partial<Record<keyof SpeechStatus, unknown>>
    const count = typeof v.used === 'number' && typeof v.limit === 'number' ? { used: v.used, limit: v.limit } : {}
    return { available: v.available === true, ...count }
  } catch {
    return null
  }
}

const count = (n: number) => n.toLocaleString('en-US')
const OLD_VOICES = "words play with recordings and this device's own voice"

/** What Settings says under Voice. `status` is undefined while it is being asked. */
export function speechStatusText(status: SpeechStatus | null | undefined, server: ServerState['kind']): string {
  if (status === undefined) return 'Checking whether the natural voice is set up…'
  if (status?.available) {
    return `Natural voice (Google) is on. Each word, phrase and sentence is made once, then kept, so it also plays offline. ${count(status.used ?? 0)} of ${count(status.limit ?? 0)} free characters used this month.`
  }
  if (status?.limit !== undefined && (status.used ?? 0) >= status.limit) {
    return `This month's ${count(status.limit)} free characters for the natural voice are used up. Sounds already made still play; until next month, new ones are replaced: ${OLD_VOICES}.`
  }
  if (status === null || server === 'unavailable') return `The Word Garden server can't be reached right now, so ${OLD_VOICES}.`
  if (server === 'not_configured') return `The server has no Notion keys yet (see Notion account below), so ${OLD_VOICES}.`
  if (server !== 'signed_in') return `Connect Notion (below) with an account that is allowed to use the natural voice. Until then, ${OLD_VOICES}.`
  return `Natural voice not set up for this Notion account: the server needs GOOGLE_TTS_API_KEY, the SPEECH store and this account's email in ALLOWED_EMAILS. Until then, ${OLD_VOICES}.`
}

/* ---------- playing ---------- */

/** Plays one source; true when it played. `current` turns false once a newer sound has been asked for. */
export type Player = (s: Source, slow: boolean, current: () => boolean) => Promise<boolean>

/**
 * One sound at a time: each request stops the sound before it and tries its sources in order. A request
 * that a newer one or stop() replaced stops trying, so a slow sound never plays over the next card.
 */
export function sequencer(player: Player, silence: () => void) {
  let turn = 0
  return {
    async play(sources: Source[], slow: boolean): Promise<void> {
      const mine = ++turn
      const current = () => mine === turn
      silence()
      for (const s of sources) {
        if (!current()) return
        if (await player(s, slow, current)) return
      }
    },
    /** Silence now, and drop any sound still loading. */
    stop(): void {
      turn++
      silence()
    },
  }
}

const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA'

let shared: HTMLAudioElement | null = null
let objectUrl: string | null = null
let lang: SpeechLang = 'en-US'
const natural = naturalVoice((...a) => fetch(...a))

function audioEl(): HTMLAudioElement {
  if (!shared) {
    shared = new Audio()
    shared.preload = 'auto'
  }
  return shared
}

export function setVoiceLang(l: SpeechLang) {
  lang = l
}

function pickVoice(): SpeechSynthesisVoice | undefined {
  if (!('speechSynthesis' in window)) return undefined
  const all = window.speechSynthesis.getVoices()
  const match = all.filter(v => v.lang.replace('_', '-') === lang)
  const pool = match.length ? match : all.filter(v => v.lang.startsWith('en'))
  return pool.find(v => /enhanced|premium|natural/i.test(v.name)) ?? pool.find(v => v.localService) ?? pool[0]
}

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

/** The device voice. Resolves when it has finished (or at once if speech is unavailable). */
function speakDevice(text: string, slow: boolean): Promise<void> {
  return new Promise(resolve => {
    if (!canSpeak()) return resolve()
    try {
      const u = new SpeechSynthesisUtterance(text)
      u.lang = lang
      u.rate = slow ? 0.6 : 0.92
      const v = pickVoice()
      if (v) u.voice = v
      u.onend = () => resolve()
      u.onerror = () => resolve()
      window.speechSynthesis.speak(u)
    } catch {
      resolve()
    }
  })
}

/** Plays an address on the shared audio element (the one unlockAudio allowed). Slowly keeps the pitch. */
async function playUrl(src: string, slow: boolean): Promise<boolean> {
  try {
    const a = audioEl()
    a.src = src
    a.defaultPlaybackRate = a.playbackRate = slow ? 0.7 : 1
    ;(a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true
    await a.play()
    return true
  } catch {
    return false
  }
}

const playSource: Player = async (s, slow, current) => {
  if (s.kind === 'device') {
    await speakDevice(s.text, slow)
    return true
  }
  if (s.kind === 'recording') return playUrl(s.url, slow)
  const blob = await natural.get(s.text, lang)
  if (!blob || !current()) return false
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = URL.createObjectURL(blob)
  return playUrl(objectUrl, slow)
}

function stopSound(): void {
  shared?.pause()
  if (canSpeak()) {
    try {
      window.speechSynthesis.cancel()
    } catch {
      // ignore
    }
  }
}

const inTurn = sequencer(playSource, stopSound)

/**
 * A sound may start only after the server answers, which on iPad is too late to count as the tap. So a
 * tap first unlocks the audio element and the device voice, as Start practice does.
 */
function start(sources: Source[], slow: boolean): Promise<void> {
  if (typeof navigator !== 'undefined' && (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false) unlockAudio()
  return inTurn.play(sources, slow)
}

/** Say a word, phrase or sentence: the natural voice, else the device voice. */
export function speak(text: string, slow = false): Promise<void> {
  return start(textSources(text), slow)
}

/** Play the word: the natural voice, else its recording in the chosen accent, else the device voice. */
export function playWord(word: Pick<Word, 'word' | 'audioUrl'>, slow = false): Promise<void> {
  return start(wordSources(word, lang), slow)
}

/** Stop any sound and drop one still loading: call when the card changes or practice ends. */
export function stopSounds(): void {
  inTurn.stop()
}

/** Call from a tap (Start practice): iPad Safari only allows sound after a user gesture. */
export function unlockAudio(): void {
  try {
    const a = audioEl()
    a.src = SILENT_WAV
    void a.play().catch(() => undefined)
  } catch {
    // ignore
  }
  if (canSpeak()) {
    try {
      window.speechSynthesis.getVoices()
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(''))
    } catch {
      // ignore
    }
  }
}
