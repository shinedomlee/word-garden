import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cachedLookup, db } from '../src/lib/db'
import { fetchSimpleWiktionary, htmlToText, parseWiktionary, spellings } from '../src/lib/dictionary'
import { draftFromLookup } from '../src/lib/drafts'
import { DEFAULT_SETTINGS } from '../src/lib/types'

/** A fake web: maps exact URLs to JSON (anything else is a 404) and records what was asked. */
function fakeWeb(pages: Record<string, unknown>) {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    return url in pages ? Response.json(pages[url]) : new Response('{}', { status: 404 })
  })
  return asked
}
afterEach(() => vi.unstubAllGlobals())

const SIMPLE = (t: string) => `https://simple.wiktionary.org/w/api.php?action=parse&page=${t}&prop=wikitext&format=json&formatversion=2&origin=*`
const FREE = (t: string) => `https://api.dictionaryapi.dev/api/v2/entries/en/${t}`
const WIKT = (t: string) => `https://en.wiktionary.org/api/rest_v1/page/definition/${t}`

const februaryWikitext = '== Proper noun ==\n# The second [[month]] of the [[year]].\n#: \'\'Valentine\'s Day is in February.\'\''
const februaryWiktionary = {
  en: [{
    partOfSpeech: 'Proper noun',
    language: 'English',
    definitions: [
      { definition: '' },
      { definition: 'The <a href="/wiki/second">second</a> month&nbsp;of the year &amp; the shortest.', examples: ['<i>Susan was born on <b>February</b> 29.</i>'] },
    ],
  }],
}

describe('dictionary lookups', () => {
  it('tries lowercase, then Capitalized, then the typed spelling', () => {
    expect(spellings('february')).toEqual(['february', 'February'])
    expect(spellings(' NASA ')).toEqual(['nasa', 'Nasa', 'NASA'])
    expect(spellings('apple')).toEqual(['apple', 'Apple'])
  })

  it('finds words that Simple Wiktionary only has capitalized (months, days)', async () => {
    const asked = fakeWeb({ [SIMPLE('February')]: { parse: { wikitext: februaryWikitext } } })
    const senses = await fetchSimpleWiktionary('february')
    expect(senses[0]).toMatchObject({ pos: 'proper noun', definition: 'The second month of the year.', example: "Valentine's Day is in February." })
    expect(asked).toEqual([SIMPLE('february'), SIMPLE('February')])
  })

  it('reads English Wiktionary definitions as plain text', () => {
    const r = parseWiktionary(februaryWiktionary, 'February')!
    expect(r.senses).toEqual([{ pos: 'proper noun', definition: 'The second month of the year & the shortest.', example: 'Susan was born on February 29.', source: 'wiktionary' }])
    expect(r.sourceUrl).toBe('https://en.wiktionary.org/wiki/February')
    expect(parseWiktionary({ en: [{ definitions: [{ definition: '' }] }] }, 'x')).toBeNull()
    expect(htmlToText('it&#39;s &#x263A; &lt;ok&gt;')).toBe("it's ☺ <ok>")
  })

  it('spells a word the way the dictionary has it when only the capital differs', () => {
    const r = parseWiktionary(februaryWiktionary, 'February')
    expect(draftFromLookup('february', r, [], DEFAULT_SETTINGS).draft.word).toBe('February')
    expect(draftFromLookup('Apple', { ...r!, word: 'apple' }, [], DEFAULT_SETTINGS).draft.word).toBe('Apple')
  })

  it('falls back to English Wiktionary, and never trusts a cached "not found"', async () => {
    // An old version cached February as not found.
    await db.lookups.put({ word: 'february', data: null, simple: [], at: new Date() })
    fakeWeb({ [WIKT('February')]: februaryWiktionary })
    const r = await cachedLookup('February')
    expect(r.data?.senses[0].definition).toBe('The second month of the year & the shortest.')
    expect((await db.lookups.get('february'))?.data?.word).toBe('February')

    // A word no dictionary knows is not cached, so it is looked up again next time.
    const asked = fakeWeb({})
    expect(await cachedLookup('zzxq')).toEqual({ data: null, simple: [] })
    expect(await db.lookups.get('zzxq')).toBeUndefined()
    expect(asked).toContain(FREE('zzxq'))
  })
})
