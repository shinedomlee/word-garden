/** Small things the app and its server must agree on. */

/** Sent by the app's own pages on every server call; blocks requests from other sites. */
export const APP_HEADER = 'x-word-garden'

/** The largest input the sentence checker accepts (each check costs money). */
export const CHECK_LIMITS = { word: 60, meaning: 400, sentence: 300, base: 80, pos: 30, otherMeanings: 6 } as const

/** Which meaning of the word Chris's sentence uses, as the sentence checker reports it. */
export const MEANING_USED = ['this', 'other', 'unclear'] as const
export type MeaningUsed = (typeof MEANING_USED)[number]
export const isMeaningUsed = (x: unknown): x is MeaningUsed => (MEANING_USED as readonly unknown[]).includes(x)

/** A model the sentence checker offers, as the server lists it for Settings. */
export interface CheckerModel { id: string; label: string; note?: string }
/** The device's chosen model while it is still offered, else the first (the default). */
export const pickModel = <T extends CheckerModel>(models: readonly T[], wanted: unknown): T | undefined => models.find(m => m.id === wanted) ?? models[0]

export const isJsonResponse = (r: Response) => (r.headers.get('Content-Type') ?? '').includes('application/json')

/** A signal that gives up after ms, where the browser supports it. */
export const timeout = (ms: number): AbortSignal | undefined => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined)

/** The natural voice (Google Text-to-Speech through the server): the longest text it makes into a sound. */
export const SPEECH_LIMIT = 300
/** Part of every sound's address. Raise it when the voice changes, so sounds kept in the old voice are not used. */
export const SPEECH_VERSION = 1
export type SpeechLang = 'en-US' | 'en-GB'
export const isSpeechLang = (x: unknown): x is SpeechLang => x === 'en-US' || x === 'en-GB'
/** Spaces tidied, so the same text always has the same address (and is made and counted once). */
export const cleanSpeech = (text: string) => text.replace(/\s+/g, ' ').trim()
export const fitsSpeech = (text: string) => {
  const t = cleanSpeech(text)
  return t.length > 0 && t.length <= SPEECH_LIMIT
}
/** What /api/speech says: whether the natural voice can be used, and this month's characters (for allowed accounts). */
export interface SpeechStatus { available: boolean; used?: number; limit?: number }
