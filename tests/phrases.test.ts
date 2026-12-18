import { describe, expect, it } from 'vitest'
import { handle } from '../server/api'
import { phraseDraft } from '../src/lib/drafts'
import { checkTyped } from '../src/lib/grading'
import { defaultKey, gapChoices, groupPhrase, isPhrase, PARTICLES, PAIR_VERBS } from '../src/lib/phrases'
import { gapText } from '../src/lib/wordUse'
import { TATOEBA_CREDIT } from '../src/lib/sentences'
import { DEFAULT_SETTINGS } from '../src/lib/types'

describe('phrases', () => {
  it('finds the word that is hardest to remember', () => {
    expect(isPhrase('look at')).toBe(true)
    expect(isPhrase('meadow')).toBe(false)
    const key = (t: string) => t.split(' ')[defaultKey(t)]
    expect(key('look at')).toBe('at')
    expect(key('reach out')).toBe('out')
    expect(key('take care of')).toBe('of')
    expect(key('a herd of')).toBe('herd')
    expect(key('a bale of hay')).toBe('bale')
    expect(key('make a decision')).toBe('make')
    expect(key('Last but not least')).toBe('least')
  })

  it('knows group words and what they go with', () => {
    expect(groupPhrase('a bale of')).toMatchObject({ noun: 'bale', thing: 'hay' })
    expect(groupPhrase('Herd of elephants')).toMatchObject({ noun: 'herd', thing: 'elephants' })
    expect(groupPhrase('a lot of')).toBeNull()
    expect(groupPhrase('look at')).toBeNull()
  })

  it('makes the gap from a sentence that uses the phrase, or from the phrase itself', () => {
    expect(gapText('look at', 1, ['I like to sit.', 'Look at the stars tonight!'])).toEqual({ text: 'Look _____ the stars tonight!', answer: 'at' })
    expect(gapText('a bale of', 1)).toEqual({ text: 'a _____ of hay', answer: 'bale' })
    expect(gapText('last but not least', 3)).toEqual({ text: 'last but not _____', answer: 'least' })
    expect(gapText('make a decision', 0, ['We must make a quick decision.'])).toEqual({ text: '_____ a decision', answer: 'make' })
  })

  it('offers look-alike choices for small words, pair verbs and group words', () => {
    const at = gapChoices('at')!
    expect(at).toContain('at')
    expect(at).toHaveLength(4)
    expect(at.every(c => PARTICLES.includes(c))).toBe(true)
    expect(gapChoices('make')!.every(c => PAIR_VERBS.includes(c))).toBe(true)
    expect(gapChoices('herd')).toHaveLength(4)
    expect(gapChoices('herd')!.every(c => ['herd', 'flock', 'pack', 'school', 'swarm', 'pride', 'colony', 'litter', 'pod', 'gaggle', 'troop', 'brood', 'crowd', 'team', 'band', 'gang'].includes(c))).toBe(true)
    expect(gapChoices('loaf')).not.toContain('herd')
    expect(gapChoices('least')).toBeNull()
  })

  it('accepts a phrase typed with or without punctuation', () => {
    expect(checkTyped('last but not least', 'Last, but not least.').correct).toBe(true)
    expect(checkTyped('look at', ' look   at ').correct).toBe(true)
  })
})

describe('phrase drafts', () => {
  const sentences = ['The farmer carried a bale of hay.', 'Hay is dry grass.', 'A bale of straw fell off the truck.']

  it('gives a group word its meaning, partners and sentences', () => {
    const { draft } = phraseDraft('a bale of', null, [], sentences, DEFAULT_SETTINGS)
    expect(draft.definition).toContain('bundle of hay')
    expect(draft.hook).toBe('Goes with: hay, straw, cotton.')
    expect(draft.keyWord).toBe(1)
    expect(draft.meanings?.[0].example).toBe('The farmer carried a bale of hay.')
    expect(draft.examples).toEqual(['A bale of straw fell off the truck.'])
    expect(draft.sentenceCredit).toBe(TATOEBA_CREDIT)
  })

  it('keeps dictionary meanings for other phrases and adds a sentence that uses them', () => {
    const data = { word: 'look at', ipa: '', audioUrl: '', senses: [{ pos: 'verb', definition: 'To observe or watch.', source: 'wiktionary' as const }], sourceUrl: '', license: '' }
    const { draft } = phraseDraft('look at', data, [], ['Look at the stars tonight!'], DEFAULT_SETTINGS)
    expect(draft.definition).toBe('To observe or watch.')
    expect(draft.meanings?.[0].example).toBe('Look at the stars tonight!')
    expect(draft.keyWord).toBe(1)
    expect(draft.syllables).toEqual(['look', 'at'])
  })

  it('works without sentences (no credit then)', () => {
    const { draft } = phraseDraft('a herd of', null, [], [], DEFAULT_SETTINGS)
    expect(draft.sentenceCredit).toBeUndefined()
    expect(draft.examples).toEqual([])
  })
})

describe('example sentences from Tatoeba', () => {
  it('asks Tatoeba for the exact phrase, in sentences of 5 to 14 words', async () => {
    let asked = ''
    const fake = (async (url: string) => {
      asked = url
      return Response.json({ results: [
        { id: 1, text: 'Make a decision!' },
        { id: 2, text: 'It is time for you to make a decision about the trip to the mountains next summer with everyone.' },
        { id: 3, text: 'We have to make a decision today.' },
        { id: 4, text: 'Did you make a decision?' },
      ] })
    }) as unknown as typeof fetch
    const r = await handle(new Request('https://x.test/api/sentences?q=make%20a%20decision', { headers: { 'x-word-garden': '1' } }), {}, fake)
    expect(new URL(asked).searchParams.get('query')).toBe('="make a decision"')
    expect(new URL(asked).searchParams.get('word_count_min')).toBe('5')
    expect(await r.json()).toEqual({ sentences: [{ id: 3, text: 'We have to make a decision today.' }, { id: 4, text: 'Did you make a decision?' }] })
  })

  it('only answers the app', async () => {
    const r = await handle(new Request('https://x.test/api/sentences?q=look%20at'), {}, (() => { throw new Error('must not call') }) as unknown as typeof fetch)
    expect(r.status).toBe(403)
  })
})
