/**
 * Is a word (or phrase) used in a sentence, and where? One rule for everything: picking example
 * sentences, blanking the word in practice (cloze), making phrase gaps, and checking the sentences
 * Chris writes. Pure functions: no storage, no network.
 */
import { normalize } from './grading'
import { suggestForms } from './irregular'
import { defaultKey, groupPhrase, isPhrase, PARTICLES, phraseWords } from './phrases'
import { CHECK_LIMITS } from './shared'
import type { Grade, Word } from './types'
import { escapeRegExp } from './util'

const ARTICLES = new Set(['a', 'an', 'the'])
/** Particles that can move after the object (pick it up, look the word up); look AT and take care OF cannot. */
const SEPARABLE = new Set(['up', 'out', 'off', 'on', 'down', 'away', 'back', 'over', 'in', 'around'])

/**
 * The real forms of a word: glimpse → glimpses, glimpsed, glimpsing; stop → stopped; study → studied;
 * lie → lying; use → using; go → went, gone (irregular). Only these count, so "planted" is not "play".
 */
export function inflections(word: string): string[] {
  const w = word.toLowerCase()
  const out = new Set([w, `${w}'s`, `${w}s`, `${w}es`, `${w}ed`, `${w}d`, `${w}ing`, `${w}er`, `${w}ers`, `${w}est`, `${w}ly`])
  if (w.endsWith('ie')) out.add(`${w.slice(0, -2)}ying`)
  else if (w.endsWith('e')) for (const e of ['ing', 'ed', 'er', 'est']) out.add(w.slice(0, -1) + e)
  if (/[^aeiou]y$/.test(w)) for (const e of ['ies', 'ied', 'ier', 'iest', 'ily']) out.add(w.slice(0, -1) + e)
  // A short word ending consonant-vowel-consonant doubles its last letter: stop → stopped, run → running.
  if (/(^|[^aeiou])[aeiou][bdgklmnprt]$/.test(w)) for (const e of ['ed', 'ing', 'er', 'est']) out.add(w + w.at(-1) + e)
  for (const f of suggestForms(w)) for (const v of [f.value, ...f.alts]) out.add(v)
  return [...out].sort((a, b) => b.length - a.length)
}

const alternatives = (forms: string[]) => `(${forms.map(escapeRegExp).join('|')})`

/**
 * Where the word or phrase is used: each of its words as found in the sentence, with positions.
 * A phrase may change its first word (looked at, took care of), keep another article (the herd of),
 * and a phrasal verb may have one or two words in the middle (pick it up).
 */
export function findUse(sentence: string, text: string): { start: number; end: number; parts: { start: number; end: number; text: string }[]; skipped: number } | null {
  const ws = phraseWords(text)
  if (!ws[0]) return null
  const skipped = ws.length > 1 && ARTICLES.has(ws[0].toLowerCase()) ? 1 : 0
  const core = ws.slice(skipped)
  const separable = core.length === 2 && SEPARABLE.has(core[1].toLowerCase())
  const between = separable ? "\\s+(?:[a-z']+\\s+){0,2}" : '\\s+'
  const groups = core.map((w, i) => (i === 0 ? alternatives(inflections(w)) : `(${escapeRegExp(w)})`))
  const re = new RegExp(`(?<![a-z'])${groups.join(between)}(?![a-z'])`, 'id')
  const m = re.exec(sentence)
  if (!m?.indices) return null
  const parts = core.map((_, i) => ({ start: m.indices![i + 1]![0], end: m.indices![i + 1]![1], text: m[i + 1] }))
  return { start: m.index, end: m.index + m[0].length, parts, skipped }
}

/** True when the sentence uses the word or phrase. */
export const usesWord = (sentence: string, text: string) => findUse(sentence, text) !== null

/** The sentence with the word (every time) or the phrase (once) replaced by a blank, or null. */
export function clozeOf(sentence: string, text: string): string | null {
  let out = sentence
  let found = false
  for (let hit = findUse(out, text); hit; hit = findUse(out, text)) {
    out = `${out.slice(0, hit.start)}_____${out.slice(hit.end)}`
    found = true
    if (phraseWords(text).length > 1) break
  }
  return found ? out : null
}

const BLANK = '_____'
const PARTICLE_SET = new Set(PARTICLES)

/** Every use of one word or phrase blanked. A particle is matched exactly, so hiding "on" leaves "only". */
function blankAll(text: string, w: string): string {
  if (PARTICLE_SET.has(w.toLowerCase())) return text.replace(new RegExp(`(?<![a-z'])${escapeRegExp(w)}(?![a-z'])`, 'gi'), BLANK)
  let out = text
  // Each pass replaces letters with a blank, so the loop ends.
  for (let hit = findUse(out, w); hit; hit = findUse(out, w)) out = `${out.slice(0, hit.start)}${BLANK}${out.slice(hit.end)}`
  return out
}

/** What must not show while a word is hidden: the word or phrase, its other accepted spellings, and a phrase's key word ("cup" in "a cup of"). */
export function wordsToHide(w: Pick<Word, 'word' | 'altSpellings' | 'keyWord'>): string[] {
  const key = isPhrase(w.word) ? phraseWords(w.word)[w.keyWord ?? defaultKey(w.word)] : undefined
  return [...new Set([w.word, ...(w.altSpellings ?? []), ...(key ? [key] : [])].filter(Boolean))]
}

/**
 * Text shown while the word is hidden (a meaning on a Recall card, a choice of meanings), with the
 * word blanked every time so it does not give the answer away: "If there is an _____, a disease…".
 */
export function hideWord(text: string, words: string | string[]): string {
  return (typeof words === 'string' ? [words] : words).reduce(blankAll, text)
}

type Meant = Pick<Word, 'word' | 'altSpellings' | 'keyWord' | 'definition'>
export interface MeaningOption { label: string; full: string; correct: boolean }

/**
 * Options for "What does it mean?": the right meaning first (the caller shuffles), then up to `n`
 * others, each with its own word hidden. Hiding must not become a clue, so the others are picked to
 * look alike: with a blank when the right one has one, without when it has none (others fill in
 * if there are too few). An option that names the word asked about, or reads the same as another, is left out.
 */
export function meaningOptions(target: Meant, others: Meant[], n = 3): MeaningOption[] {
  const option = (w: Meant, correct: boolean): MeaningOption => ({ label: hideWord(w.definition, wordsToHide(w)), full: w.definition, correct })
  const right = option(target, true)
  const blanked = (o: MeaningOption) => o.label !== o.full
  const seen = new Set([right.label.toLowerCase()])
  const wrong = others
    .filter(w => !usesWord(w.definition, target.word))
    .map(w => option(w, false))
    .filter(o => (seen.has(o.label.toLowerCase()) ? false : (seen.add(o.label.toLowerCase()), true)))
  const alike = wrong.filter(o => blanked(o) === blanked(right))
  return [right, ...[...alike, ...wrong.filter(o => !alike.includes(o))].slice(0, n)]
}

/** The phrase as Chris will see it in a gap: "She looked _____ the sky", "a _____ of hay". */
export function gapText(phrase: string, key: number, sentences: string[] = []): { text: string; answer: string } {
  const ws = phraseWords(phrase)
  for (const s of sentences) {
    const hit = findUse(s, phrase)
    const part = hit?.parts[key - hit.skipped]
    if (!hit || !part) continue
    return { text: `${s.slice(0, part.start)}_____${s.slice(part.end)}`, answer: part.text }
  }
  const shown = ws.map((w, i) => (i === key ? '_____' : w))
  // "a bale of" alone does not say what kind of bale: add what it is used with.
  const g = groupPhrase(phrase)
  if (g && /of$/i.test(phrase.trim())) shown.push(g.thing)
  return { text: shown.join(' '), answer: ws[key] ?? ws[ws.length - 1] }
}

/** Sentences that use the word, without repeats or ones already kept, up to max. */
export function sentencesUsing(text: string, sentences: string[], existing: string[] = [], max = 4): string[] {
  const seen = new Set(existing.map(normalize))
  const out: string[] = []
  for (const s of sentences) {
    const key = normalize(s)
    if (seen.has(key) || !usesWord(s, text)) continue
    seen.add(key)
    out.push(s.trim())
    if (out.length >= max) break
  }
  return out
}

/* ---------- Chris's own sentence ---------- */

export type SentenceProblem = 'missing-word' | 'too-short' | 'too-long' | 'copied' | 'repeated'

export const PROBLEM_TEXT: Record<SentenceProblem, string> = {
  'missing-word': 'Use the word in your sentence.',
  'too-short': 'Write a whole sentence, at least 5 words.',
  'too-long': 'That is a lot! Keep it to one sentence.',
  copied: 'Make up your own sentence instead of copying the example.',
  repeated: 'Write a real sentence, not just the word again and again.',
}

/**
 * Instant checks before a sentence goes to the checker. They make sure Chris tried; they
 * cannot tell whether the meaning is right ("I ate a glimpse" passes).
 */
export function checkOwnSentence(sentence: string, text: string, examples: string[]): { ok: boolean; problems: SentenceProblem[] } {
  if (sentence.trim().length > CHECK_LIMITS.sentence) return { ok: false, problems: ['too-long'] }
  const tokens = normalize(sentence).split(' ').filter(Boolean)
  const problems: SentenceProblem[] = []
  if (!usesWord(sentence, text)) problems.push('missing-word')
  if (tokens.length < 5) problems.push('too-short')
  else {
    if (examples.some(e => normalize(e) === normalize(sentence))) problems.push('copied')
    const ws = phraseWords(text).map(w => w.toLowerCase())
    const own = new Set([...ws, ...inflections(ws[ws.length > 1 && ARTICLES.has(ws[0]) ? 1 : 0])])
    if (new Set(tokens.filter(t => !own.has(t))).size < 2) problems.push('repeated')
  }
  return { ok: problems.length === 0, problems }
}

export type Verdict = 'correct' | 'almost' | 'wrong'

/** Right meaning → Good (Hard after seeing an example); right meaning with something to fix → Hard; wrong → Again. */
export function gradeForVerdict(v: Verdict, hints = 0): { grade: Grade; correct: boolean } {
  if (v === 'wrong') return { grade: 1, correct: false }
  return { grade: v === 'correct' && hints === 0 ? 3 : 2, correct: true }
}

/** The list starting at a different place each turn, so practice takes turns between sentences. */
export function rotate<T>(list: T[], n: number): T[] {
  if (!list.length) return []
  const i = ((n % list.length) + list.length) % list.length
  return [...list.slice(i), ...list.slice(0, i)]
}
