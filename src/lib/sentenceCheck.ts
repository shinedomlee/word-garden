/** Asking Word Garden's server whether Chris used a word correctly in a sentence. */
import { linkText } from './irregular'
import { meaningsOf } from './meanings'
import type { ServerState } from './notion'
import { APP_HEADER, CHECK_LIMITS, isJsonResponse, isMeaningUsed, pickModel, timeout, type CheckerModel, type MeaningUsed } from './shared'
import type { Word } from './types'
import type { Verdict } from './wordUse'

export interface CheckInput {
  word: string
  /** The meaning Chris is practicing, in the words the app shows. */
  meaning: string
  sentence: string
  /** For an irregular form: how it links to its base word ('past tense of "go"'). */
  base?: string
  /** The practiced meaning's part of speech (noun, verb…). */
  pos?: string
  /** The word's other meanings in the app, so the checker can tell which one Chris used. */
  otherMeanings?: string[]
}

/** What the checker found. The app decides the verdict from these (see verdictFor on the server). */
export interface SentenceChecks {
  grammar: boolean
  sense: boolean
  /** this: the meaning asked for; other: clearly another meaning; unclear: the sentence does not show which (or misuses the word). */
  meaning: MeaningUsed
}

export interface SentenceVerdict {
  verdict: Verdict
  /** One or two friendly sentences for Chris. */
  tip: string
  /** Chris's sentence, fixed or improved, keeping the idea. */
  better: string
  checks?: SentenceChecks
}

/** Whether the checker can take this word at all. A word it cannot take gets no Use-it card. */
export const fitsChecker = (w: Pick<Word, 'word'>) => w.word.trim().length > 0 && w.word.length <= CHECK_LIMITS.word

/** Text cut to fit, at a word boundary: "a place that keeps money…". */
function clip(text: string, max: number): string {
  const t = text.trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length).replace(/[\s,;:]+$/, '')}…`
}

/**
 * What is sent for Chris's sentence about meaning `mi` of a word. Always within what the server
 * accepts (a refused check would turn the checker off for the rest of practice): a long meaning is
 * cut, other meanings that are too long or too many are left out. Check fitsChecker first.
 */
export function checkInputFor(word: Pick<Word, 'word' | 'formOf' | 'pos' | 'definition' | 'originalDefinition' | 'meanings'>, mi: number, sentence: string): CheckInput {
  const all = meaningsOf(word)
  const m = all[mi] ?? all[0]
  const meaning = clip(m.definition, CHECK_LIMITS.meaning)
  const others = all
    .filter((_, i) => i !== mi)
    .map(o => o.definition.trim())
    .filter(d => d && d.length <= CHECK_LIMITS.meaning && d !== m.definition.trim())
    .slice(0, CHECK_LIMITS.otherMeanings)
  const pos = m.pos.trim()
  const base = word.formOf ? linkText(word.formOf) : ''
  return {
    word: word.word,
    meaning,
    ...(pos && pos.length <= CHECK_LIMITS.pos ? { pos } : {}),
    ...(others.length ? { otherMeanings: others } : {}),
    ...(base && base.length <= CHECK_LIMITS.base ? { base } : {}),
    sentence: sentence.trim(),
  }
}

const isChecks = (c: unknown): c is SentenceChecks => {
  const x = c as Partial<SentenceChecks> | null
  return !!x && typeof x.grammar === 'boolean' && typeof x.sense === 'boolean' && isMeaningUsed(x.meaning)
}
const isVerdict = (v: unknown): v is Verdict => v === 'correct' || v === 'almost' || v === 'wrong'

export interface CheckerStatus { available: boolean; provider?: string; models?: CheckerModel[] }

const isModel = (m: unknown): m is CheckerModel => {
  const x = m as Partial<CheckerModel> | null
  return !!x && typeof x.id === 'string' && typeof x.label === 'string'
}

/** Whether the checker is set up for this device's Notion account, and which AI it uses. Null when the server cannot be reached. */
export async function sentenceCheckStatus(fetchFn: typeof fetch = (...a) => fetch(...a), ms = 4000): Promise<CheckerStatus | null> {
  try {
    // Practice waits for this answer, so it must be quick: no answer in 4 seconds means no checker today.
    const r = await fetchFn('/api/check-sentence', { cache: 'no-store', signal: timeout(ms) })
    if (!r.ok || !isJsonResponse(r)) return null
    const v = (await r.json()) as { available?: unknown; provider?: unknown; models?: unknown }
    if (v.available !== true) return { available: false }
    const models = Array.isArray(v.models) ? v.models.filter(isModel) : []
    return { available: true, ...(typeof v.provider === 'string' ? { provider: v.provider } : {}), ...(models.length ? { models } : {}) }
  } catch {
    return null
  }
}

/** True when the checker is set up and this device is signed in. False offline or without a server. */
export async function sentenceCheckAvailable(fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<boolean> {
  return (await sentenceCheckStatus(fetchFn))?.available === true
}

/** Whether practice uses the checker. With Use it off in Settings there are no sentence cards, and the server is not asked. */
export function sessionChecker(enabled: boolean, ask: () => Promise<boolean> = sentenceCheckAvailable): Promise<boolean> {
  return enabled ? ask() : Promise.resolve(false)
}

/** The Settings switch: it can always be turned off, and turned on only when the checker is ready. */
export function switchState(status: CheckerStatus | null | undefined, saved: boolean): { checked: boolean; canChange: boolean } {
  return { checked: saved, canChange: saved || status?.available === true }
}

/** What Settings says under the Use it direction. `status` is undefined while it is being asked. */
export function checkerStatusText(status: CheckerStatus | null | undefined, server: ServerState['kind'], s: { learner: string; on: boolean; model?: string }): string {
  if (status === undefined) return 'Checking whether the AI sentence checker is set up…'
  if (status?.available) {
    const ai = pickModel(status.models ?? [], s.model)?.label ?? status.provider ?? 'The AI'
    if (!s.on) return `Off. ${ai} is ready to check ${s.learner}'s sentences when Use it is on.`
    return `Ready: ${ai} checks the sentences ${s.learner} writes in Use it. Each check costs a little. Without the checker (offline), Use-it cards wait for another day.`
  }
  if (status === null || server === 'unavailable') return "The Word Garden server can't be reached right now, so the AI checker is off."
  if (server === 'not_configured') return 'The server has no Notion keys yet (see Notion account below), so the AI checker is off.'
  if (server !== 'signed_in') return 'Connect Notion (below) with an account that is allowed to use the AI checker.'
  return "Not set up for this Notion account: the server needs an AI key (GEMINI_API_KEY or ANTHROPIC_API_KEY) and this account's email in ALLOWED_EMAILS."
}

/** What is sent to the server: the sentence to judge, and the device's chosen model ('' for the default). */
export type CheckRequest = CheckInput & { model?: string }

/** The checker's verdict, or null when it could not answer (offline, signed out, overloaded). */
export async function requestSentenceCheck(input: CheckRequest, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<SentenceVerdict | null> {
  try {
    const r = await fetchFn('/api/check-sentence', {
      method: 'POST',
      headers: { [APP_HEADER]: '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: timeout(30_000),
    })
    if (!r.ok || !isJsonResponse(r)) return null
    const v = (await r.json()) as Partial<SentenceVerdict>
    if (!isVerdict(v.verdict)) return null
    return { verdict: v.verdict, tip: v.tip ?? '', better: v.better ?? '', ...(isChecks(v.checks) ? { checks: v.checks } : {}) }
  } catch {
    return null
  }
}
