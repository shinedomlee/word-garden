import type { LookupResult } from './dictionary'
import type { WordDraft } from './db'
import { suggestForms } from './irregular'
import { meaningsOf, withPrimary } from './meanings'
import { defaultKey, groupPhrase, phraseWords } from './phrases'
import { TATOEBA_CREDIT } from './sentences'
import { stressIndex, syllabify } from './syllables'
import type { FormLink, Meaning, Sense, Settings, Word } from './types'
import { clozeOf, sentencesUsing, usesWord } from './wordUse'

/** How many extra example sentences a word keeps (besides the one with each meaning). */
export const MAX_EXAMPLES = 4

/**
 * Add example sentences (from Tatoeba) that really use the word, after the ones the word
 * already has. Credit is recorded only when a sentence was added.
 */
export function withExamples(draft: WordDraft, sentences: string[]): WordDraft {
  const have = [...meaningsOf(draft).map(m => m.example ?? ''), ...draft.examples].filter(Boolean)
  const room = Math.max(0, MAX_EXAMPLES - draft.examples.length)
  const added = sentencesUsing(draft.word, sentences, have, room)
  return added.length ? { ...draft, examples: [...draft.examples, ...added], sentenceCredit: TATOEBA_CREDIT } : draft
}

/* ---------- drafts ---------- */

/** The editable part of a stored word (without ids, dates or status). */
export function toDraft(w: Word): WordDraft {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id: _id, createdAt: _c, updatedAt: _u, introducedAt: _i, status: _s, ...draft } = w
  return draft
}

export const blankMeaning = (): Meaning => ({ pos: '', definition: '', originalDefinition: '' })
export const meaningFromSense = (s: Sense): Meaning => ({ pos: s.pos, definition: s.definition, originalDefinition: s.definition, example: s.example })

export function blankDraft(word: string, settings: Settings): WordDraft {
  const w = word.trim()
  return {
    word: w, pos: '', definition: '', originalDefinition: '', meanings: [blankMeaning()], examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: syllabify(w), stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: settings.addedBy, mySentence: '', hook: '', sourceUrl: '',
  }
}

/** A draft with the first (simplest) meaning ticked; the person adding the word can tick more. */
export function draftFromLookup(word: string, data: LookupResult | null, simple: Sense[], settings: Settings, metIn = ''): { draft: WordDraft; senses: Sense[] } {
  const senses = [...simple, ...(data?.senses ?? [])]
  // Words the dictionary only knows capitalized (February, Monday) keep that spelling.
  const found = data?.word ?? ''
  const spelled = found !== found.toLowerCase() && found.toLowerCase() === word.trim().toLowerCase() ? found : word
  const base = blankDraft(spelled, settings)
  const ipa = data?.ipa ?? ''
  const first = senses[0]
  const meanings = first
    ? [{ ...meaningFromSense(first), example: first.example ?? data?.senses.find(s => s.example && s.pos === first.pos)?.example }]
    : [blankMeaning()]
  return {
    senses,
    draft: withPrimary({
      ...base,
      meanings,
      metIn,
      ipa,
      audioUrl: data?.audioUrl ?? '',
      stress: stressIndex(ipa, base.syllables.length),
      sourceUrl: data?.sourceUrl ?? '',
    }),
  }
}

/* ---------- irregular forms as words of their own ---------- */

/** Meanings that fit a form: verb meanings for "went", noun meanings for "mice". */
const fits = (link: FormLink, pos: string) => {
  const p = pos.toLowerCase()
  return (link.kinds.includes('plural') ? /noun/ : /verb/).test(p) && !/proper/.test(p)
}

/** The base word's meanings to give one of its forms. Their sentences use the base word, so they are left out. */
export function meaningsForForm(link: FormLink, meanings: Meaning[]): Meaning[] {
  const fit = meanings.filter(m => fits(link, m.pos))
  return (fit.length ? fit : meanings).map(m => ({ pos: m.pos, definition: m.definition, originalDefinition: m.originalDefinition }))
}

/** The base word's dictionary senses to choose from for a form, without sentences that do not use the form. */
export function formSenses(link: FormLink, form: string, baseSenses: Sense[]): Sense[] {
  const fitting = baseSenses.filter(s => fits(link, s.pos))
  return (fitting.length ? fitting : baseSenses).map(s => ({ ...s, example: s.example && clozeOf(s.example, form) ? s.example : undefined }))
}

/**
 * A draft for an irregular form Chris learns as a word of its own ("went"). The meanings to choose
 * from are the base word's ("go"); sound, stress and any sentence come from the form itself.
 */
export function formDraft(form: string, link: FormLink, baseSenses: Sense[], own: LookupResult | null, settings: Settings, metIn = ''): { draft: WordDraft; senses: Sense[] } {
  const senses = formSenses(link, form, baseSenses)
  const { draft } = draftFromLookup(form, own, [], settings, metIn)
  const example = own?.senses.map(s => s.example).find(e => e && clozeOf(e, form))
  const first = senses[0]
  const meanings: Meaning[] = first ? [{ pos: first.pos, definition: first.definition, originalDefinition: first.definition, ...(example ? { example } : {}) }] : [blankMeaning()]
  const alts = suggestForms(link.base).filter(f => f.value === form.trim().toLowerCase()).flatMap(f => f.alts)
  return { senses, draft: withPrimary({ ...draft, meanings, formOf: link, altSpellings: [...new Set(alts)] }) }
}

/* ---------- phrases ---------- */

/**
 * A draft for a phrase. Group words (a herd of) come from the built-in list; other phrases
 * (look at, last but not least) from the dictionary. Example sentences that really contain the
 * phrase come from Tatoeba, and the key word is chosen for the parent to change if needed.
 */
export function phraseDraft(text: string, data: LookupResult | null, simple: Sense[], sentences: string[], settings: Settings, metIn = ''): { draft: WordDraft; senses: Sense[] } {
  const t = text.trim()
  const g = groupPhrase(t)
  const base = g ? { draft: blankDraft(t, settings), senses: [] as Sense[] } : draftFromLookup(t, data, simple, settings, metIn)
  const key = defaultKey(t)
  // Only sentences that use the phrase itself are useful for practice.
  const using = sentences.filter(s => usesWord(s, t))
  const [first, ...more] = using
  const meanings = g
    ? [{ pos: 'phrase', definition: g.meaning, originalDefinition: '', ...(first ? { example: first } : {}) }]
    : meaningsOf(base.draft).map((m, i) => (i === 0 && first && !(m.example && usesWord(m.example, t)) ? { ...m, example: first } : m))
  return {
    senses: base.senses,
    draft: withPrimary({
      ...base.draft,
      meanings,
      metIn,
      syllables: phraseWords(t),
      stress: 0,
      keyWord: key,
      examples: more.slice(0, MAX_EXAMPLES),
      ...(g ? { hook: `Goes with: ${g.of.join(', ')}.` } : {}),
      ...(using.length ? { sentenceCredit: TATOEBA_CREDIT } : {}),
    }),
  }
}
