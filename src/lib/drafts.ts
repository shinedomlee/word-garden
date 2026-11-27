import type { LookupResult } from './dictionary'
import type { WordDraft } from './db'
import { withPrimary } from './meanings'
import { stressIndex, syllabify } from './syllables'
import type { Meaning, Sense, Settings, Word } from './types'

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
  const base = blankDraft(word, settings)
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

