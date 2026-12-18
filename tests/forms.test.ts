import { describe, expect, it } from 'vitest'
import { formDraft, meaningsForForm } from '../src/lib/drafts'
import { baseOf, formChain, formFrame, formsToLearn, hasForms, linkChoices, linkText } from '../src/lib/irregular'
import type { NotionClient } from '../src/lib/notion'
import { databaseProperties, P, parseRow, wordProperties, type NotionPage } from '../src/lib/notionSchema'
import { notionStore } from '../src/lib/notionSync'
import { DEFAULT_SETTINGS, type Sense, type Word } from '../src/lib/types'

describe('finding irregular forms', () => {
  it('knows what a form is a form of, and which words are base words', () => {
    expect(baseOf('went')).toEqual([{ base: 'go', kinds: ['past'] }])
    expect(baseOf('Bought')).toEqual([{ base: 'buy', kinds: ['past', 'participle'] }])
    expect(baseOf('children')).toEqual([{ base: 'child', kinds: ['plural'] }])
    expect(baseOf('got')).toEqual([{ base: 'get', kinds: ['past', 'participle'] }])
    expect(baseOf('cut')).toEqual([])
    expect(baseOf('walked')).toEqual([])
    // "went" is only a form; "lay" is also a verb of its own, so it stays a plain word unless chosen.
    expect(hasForms('went')).toBe(false)
    expect(hasForms('lay')).toBe(true)
    expect(baseOf('lay')).toEqual([{ base: 'lie', kinds: ['past'] }])
  })

  it('describes the link and the family', () => {
    expect(linkText({ base: 'go', kinds: ['past'] })).toBe('past tense of “go”')
    expect(linkText({ base: 'buy', kinds: ['participle', 'past'] })).toBe('past tense and past participle of “buy”')
    expect(formChain('go')).toBe('go · went · gone')
    expect(formChain('buy')).toBe('buy · bought')
    expect(formFrame({ base: 'go', kinds: ['participle'] })).toBe('I have _____.')
    expect(formFrame({ base: 'mouse', kinds: ['plural'] })).toBe('one mouse, two _____')
  })

  it('lists the forms a base word could add, one per spelling', () => {
    expect(formsToLearn('go')).toEqual([{ value: 'went', kinds: ['past'], alts: [] }, { value: 'gone', kinds: ['participle'], alts: [] }])
    expect(formsToLearn('buy')).toEqual([{ value: 'bought', kinds: ['past', 'participle'], alts: [] }])
    expect(formsToLearn('cut')).toEqual([])
    expect(formsToLearn('bear', ['noun'])).toEqual([])
  })
})

describe('recognizing the link', () => {
  it('offers one true link and three false ones, never another true one', () => {
    let seed = 1
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < 20; i++) {
      const went = linkChoices('went', { base: 'go', kinds: ['past'] }, rand)
      expect(went.filter(o => o.correct).map(o => o.label)).toEqual(['past tense of “go”'])
      expect(new Set(went.map(o => o.label)).size).toBe(4)
      const bought = linkChoices('bought', { base: 'buy', kinds: ['past', 'participle'] }, rand)
      expect(bought.filter(o => !o.correct).some(o => o.label.endsWith('of “buy”'))).toBe(false)
      const mice = linkChoices('mice', { base: 'mouse', kinds: ['plural'] }, rand)
      expect(mice.filter(o => !o.correct).every(o => o.label.startsWith('plural of'))).toBe(true)
    }
  })
})

describe('an irregular form as a word of its own', () => {
  const goSenses: Sense[] = [
    { pos: 'verb', definition: 'to move from one place to another', example: 'I go to school.', source: 'simple' },
    { pos: 'noun', definition: 'a turn in a game', example: 'It is your go.', source: 'wiktionary' },
    { pos: 'verb', definition: 'to leave', example: 'She went home early.', source: 'wiktionary' },
  ]

  it('takes its meaning from the base word, and its sound from itself', () => {
    const own = { word: 'went', ipa: '/wɛnt/', audioUrl: 'https://example.test/went-us.mp3', senses: [], sourceUrl: '', license: '' }
    const { draft, senses } = formDraft('went', { base: 'go', kinds: ['past'] }, goSenses, own, DEFAULT_SETTINGS, 'Charlotte’s Web')
    expect(draft.word).toBe('went')
    expect(draft.formOf).toEqual({ base: 'go', kinds: ['past'] })
    expect(draft.definition).toBe('to move from one place to another')
    // Only verb meanings; sentences that say "go" instead of "went" are left out.
    expect(senses.map(s => [s.definition, s.example])).toEqual([['to move from one place to another', undefined], ['to leave', 'She went home early.']])
    expect(draft.meanings?.[0].example).toBeUndefined()
    expect(draft.ipa).toBe('/wɛnt/')
    expect(draft.audioUrl).toContain('went')
    expect(draft.metIn).toBe('Charlotte’s Web')
  })

  it('accepts other spellings that also count', () => {
    expect(formDraft('gotten', { base: 'get', kinds: ['participle'] }, [], null, DEFAULT_SETTINGS).draft.altSpellings).toEqual(['got'])
  })

  it('gives a form the fitting meanings of its base word', () => {
    const ms = [
      { pos: 'noun', definition: 'a small animal with a long tail', originalDefinition: 'x', example: 'A mouse ran.' },
      { pos: 'verb', definition: 'to hunt mice', originalDefinition: 'y' },
    ]
    expect(meaningsForForm({ base: 'mouse', kinds: ['plural'] }, ms)).toEqual([{ pos: 'noun', definition: 'a small animal with a long tail', originalDefinition: 'x' }])
  })
})

describe('irregular forms in Notion', () => {
  const went: Word = {
    id: 'w1', word: 'went', pos: 'verb', definition: 'to move', originalDefinition: 'to move', examples: [], metIn: '', ipa: '', audioUrl: '',
    syllables: ['went'], stress: 0, altSpellings: [], watchOut: '', tags: [], addedBy: 'Parent', status: 'active', mySentence: '', hook: '',
    sourceUrl: '', createdAt: new Date('2026-11-30T10:00:00Z'), updatedAt: new Date('2026-11-30T10:00:00Z'), formOf: { base: 'go', kinds: ['past'] },
  }

  it('shows the link on the row and brings it back on another device', () => {
    const props = wordProperties(went, [], DEFAULT_SETTINGS) as Record<string, { rich_text: { text: { content: string } }[] }>
    expect(props[P.formOf].rich_text[0].text.content).toBe('past tense of “go”')
    expect(parseRow({ id: 'p', properties: props as NotionPage['properties'] }).data?.word.formOf).toEqual({ base: 'go', kinds: ['past'] })
  })

  it('adds the new column to a database made before, once', async () => {
    const calls: string[] = []
    const old = Object.fromEntries(Object.entries(databaseProperties()).filter(([k]) => k !== P.formOf))
    const client: NotionClient = {
      async request<T>(method: string, path: string, body?: unknown) {
        calls.push(`${method} ${path} ${body ? Object.keys((body as { properties: object }).properties).join(',') : ''}`.trim())
        return (method === 'GET' ? { properties: old } : {}) as T
      },
    }
    const store = notionStore(client, { databaseId: 'db', dataSourceId: 'ds-old', title: '', url: '', workspaceId: 'w' })
    await store.prepare!()
    await store.prepare!()
    expect(calls).toEqual(['GET data_sources/ds-old', `PATCH data_sources/ds-old ${P.formOf}`])
  })
})
