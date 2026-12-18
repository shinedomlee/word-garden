/**
 * The natural voice: Google Cloud Text-to-Speech (a Chirp 3 HD voice) makes each word, phrase or sentence
 * into an MP3 once. The sound is kept in Cloudflare KV for every device, and the characters sent to Google
 * are counted per month, so the voice stays within Google's free allowance. Past the limit no new sounds
 * are made, and the app plays its old voices (dictionary recordings and the device voice).
 *
 * buildSpeechRequest and monthKey are pure, audioKey only hashes, googleSpeech does the call through an
 * injected fetch, and speechAudio puts the steps together.
 */
import { SPEECH_VERSION, type SpeechLang } from '../src/lib/shared'
import { fromBase64 } from './base64'

const ENDPOINT = 'https://texttospeech.googleapis.com/v1/text:synthesize'
/** One voice for words, phrases and sentences, in both accents. Raise SPEECH_VERSION when changing it. */
export const SPEECH_VOICE = 'Kore'
/**
 * Google makes 1,000,000 Chirp 3 HD characters a month free, then charges for every character. The other
 * 100,000 are a safety margin: KV is not an exact counter (a read can miss a write made a moment before
 * elsewhere), and the free characters may be shared with other Text-to-Speech use on the billing account.
 */
export const FREE_CHARS_PER_MONTH = 900_000
/**
 * Google's time, kept well under the app's wait (6 s) so the reply arrives before the app gives up, even
 * after a second try at saving the count (about 1 s) and the KV reads and writes.
 */
export const SPEECH_TIMEOUT_MS = 4000
/** A month's count is dropped by KV two months later. */
const COUNT_TTL_SECONDS = 62 * 24 * 3600

/** The parts of a Cloudflare KV namespace the voice uses. */
export interface SpeechStore {
  get(key: string): Promise<string | null>
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>
  put(key: string, value: string | ArrayBuffer, options?: { expirationTtl?: number }): Promise<void>
}

/** Text to MP3. Throws when Google refuses, fails or is too slow. */
export type Synthesize = (text: string, lang: SpeechLang) => Promise<ArrayBuffer>
export type SpeechResult = { audio: ArrayBuffer } | { error: 'limit' | 'unavailable' }

export function buildSpeechRequest(text: string, lang: SpeechLang) {
  return {
    url: ENDPOINT,
    body: { input: { text }, voice: { languageCode: lang, name: `${lang}-Chirp3-HD-${SPEECH_VOICE}` }, audioConfig: { audioEncoding: 'MP3' } },
  }
}

const PACIFIC_MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' })

/** The key of this month's character count. Google Cloud bills by months in Pacific time, so the count does too. */
export function monthKey(now: Date): string {
  const part = (type: string) => PACIFIC_MONTH.formatToParts(now).find(p => p.type === type)?.value
  return `chars:${part('year')}-${part('month')}`
}

/** The key a sound is kept under: the voice version, the accent and a hash of the text (KV keys are short). */
export async function audioKey(text: string, lang: SpeechLang): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return `audio:v${SPEECH_VERSION}:${lang}:${Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')}`
}

/** One call to Google. The key goes in a header, so it never appears in an address or a log. */
export const googleSpeech = (apiKey: string, fetchFn: typeof fetch): Synthesize => async (text, lang) => {
  const { url, body } = buildSpeechRequest(text, lang)
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`Text-to-Speech answered ${res.status}`)
  const data = (await res.json()) as { audioContent?: unknown }
  if (typeof data.audioContent !== 'string' || !data.audioContent) throw new Error('Text-to-Speech sent no sound')
  return fromBase64(data.audioContent).buffer as ArrayBuffer
}

/** Characters sent to Google this month. */
export async function speechUsed(store: SpeechStore, now: Date): Promise<number> {
  return Number(await store.get(monthKey(now))) || 0
}

/** Counts are changed one at a time in this server, so sounds asked for together cannot pass the limit together. */
let counting: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(step: () => Promise<T>): Promise<T> {
  const run = counting.then(step, step)
  counting = run.catch(() => undefined)
  return run
}

/** KV refuses a second write to the same key within a second (429), as when a word and then its sentence are new. */
export const KV_WRITE_GAP_MS = 1100
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Count the characters before Google is asked: false at the limit. A refused save is tried once more a
 * second later; if that fails too, it throws.
 */
function reserve(store: SpeechStore, chars: number, now: Date, limit: number, pause: (ms: number) => Promise<void>): Promise<boolean> {
  return oneAtATime(async () => {
    const used = await speechUsed(store, now)
    if (used + chars > limit) return false
    const save = () => store.put(monthKey(now), String(used + chars), { expirationTtl: COUNT_TTL_SECONDS })
    try {
      await save()
    } catch {
      await pause(KV_WRITE_GAP_MS)
      await save()
    }
    return true
  })
}

export interface SpeechDeps {
  store: SpeechStore
  synthesize: Synthesize
  now: Date
  limit?: number
  /** Waits before a second try at saving the count. Tests replace it. */
  pause?: (ms: number) => Promise<void>
}

/**
 * The sound for a text: the kept one, or a new one from Google if this month's characters allow it.
 * The characters are counted before Google is asked, and a sound whose count could not be saved is not
 * made. A failed or repeated try is counted again, which errs on the safe side.
 */
export async function speechAudio(text: string, lang: SpeechLang, deps: SpeechDeps): Promise<SpeechResult> {
  const { store, synthesize, now, limit = FREE_CHARS_PER_MONTH, pause = wait } = deps
  const key = await audioKey(text, lang)
  // A failed read counts as not kept: saving the count then fails too, so nothing is made.
  const kept = await store.get(key, 'arrayBuffer').catch(() => null)
  if (kept) return { audio: kept }
  try {
    if (!(await reserve(store, text.length, now, limit, pause))) return { error: 'limit' }
  } catch (e) {
    console.warn('speech: the character count could not be saved:', e instanceof Error ? e.message : 'error')
    return { error: 'unavailable' }
  }
  let audio: ArrayBuffer
  try {
    audio = await synthesize(text, lang)
  } catch (e) {
    // Only the message is logged (it holds the status), never the key.
    console.warn('speech failed:', e instanceof Error ? e.message : 'error')
    return { error: 'unavailable' }
  }
  try {
    await store.put(key, audio)
  } catch {
    console.warn('speech: the new sound could not be kept; it will be made again next time')
  }
  return { audio }
}
