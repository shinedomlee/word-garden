import type { Sense } from './types'

export interface LookupResult {
  word: string
  ipa: string
  audioUrl: string
  senses: Sense[]
  sourceUrl: string
  license: string
}

/**
 * Spellings to try, most likely first: "february" → "February" → as typed ("NASA").
 * Wiktionary titles are case-sensitive, so months, days and names only exist capitalized.
 */
export function spellings(word: string): string[] {
  const w = word.trim()
  const lower = w.toLowerCase()
  return [...new Set([lower, lower.charAt(0).toUpperCase() + lower.slice(1), w])].filter(Boolean)
}

/* ---------- Free Dictionary API (Wiktionary data) ---------- */

interface FdPhonetic { text?: string; audio?: string }
interface FdEntry {
  word: string
  phonetic?: string
  phonetics?: FdPhonetic[]
  meanings?: { partOfSpeech: string; definitions: { definition: string; example?: string }[] }[]
  license?: { name?: string }
  sourceUrls?: string[]
}

export function parseFreeDictionary(json: unknown): LookupResult | null {
  if (!Array.isArray(json) || json.length === 0) return null
  const entries = json as FdEntry[]
  const phonetics = entries.flatMap(e => e.phonetics ?? [])
  const us = phonetics.find(p => p.audio && /-us\.mp3$/i.test(p.audio))
  const anyAudio = phonetics.find(p => p.audio)
  const audio = us ?? anyAudio
  const ipa = audio?.text || entries.find(e => e.phonetic)?.phonetic || phonetics.find(p => p.text)?.text || ''
  const senses: Sense[] = []
  for (const e of entries) {
    for (const m of e.meanings ?? []) {
      for (const d of m.definitions) {
        senses.push({ pos: m.partOfSpeech, definition: d.definition.trim(), example: d.example?.trim() || undefined, source: 'wiktionary' })
      }
    }
  }
  return {
    word: entries[0].word,
    ipa,
    audioUrl: audio?.audio ?? '',
    senses: senses.slice(0, 12),
    sourceUrl: entries[0].sourceUrls?.[0] ?? '',
    license: entries[0].license?.name ?? 'CC BY-SA',
  }
}

export async function fetchFreeDictionary(word: string, signal?: AbortSignal): Promise<LookupResult | null> {
  // This API ignores case, so only the lowercase and the typed form are worth asking for.
  for (const w of new Set([word.trim().toLowerCase(), word.trim()])) {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`, { signal })
    if (res.status === 404) continue
    if (!res.ok) throw new Error(`Dictionary lookup failed (${res.status})`)
    const r = parseFreeDictionary(await res.json())
    if (r) return r
  }
  return null
}

/* ---------- Simple English Wiktionary (plain wording for young readers) ---------- */

function cleanWikitext(s: string): string {
  let out = s
  for (let i = 0; i < 4; i++) out = out.replace(/\{\{w\|([^}|]+)(\|[^}]*)?\}\}/g, '$1')
  out = out.replace(/\{\{[^{}]*\}\}/g, '')
  out = out.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
  out = out.replace(/'''?/g, '').replace(/<[^>]+>/g, '')
  out = out.replace(/^\s*\((?:countable|uncountable|transitive|intransitive|informal|formal|plural)[^)]*\)\s*/i, '')
  return out.replace(/\s+/g, ' ').trim()
}

export function parseSimpleWikitext(text: string): Sense[] {
  const senses: Sense[] = []
  let pos = ''
  let last: Sense | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const heading = line.match(/^==+\s*([^=]+?)\s*==+$/)
    if (heading) {
      const h = heading[1].toLowerCase()
      pos = /noun|verb|adjective|adverb|preposition|pronoun|interjection|conjunction/.test(h) ? h : pos
      continue
    }
    if (/^#\s*[^:*#]/.test(line) && pos) {
      const def = cleanWikitext(line.replace(/^#\s*/, ''))
      if (def) {
        last = { pos, definition: def, source: 'simple' }
        senses.push(last)
      }
    } else if (/^#:/.test(line) && last && !last.example) {
      const ex = cleanWikitext(line.replace(/^#:\s*/, ''))
      if (ex) last.example = ex
    }
  }
  return senses.slice(0, 6)
}

export async function fetchSimpleWiktionary(word: string, signal?: AbortSignal): Promise<Sense[]> {
  for (const w of spellings(word)) {
    const url = `https://simple.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(w)}&prop=wikitext&format=json&formatversion=2&origin=*`
    const res = await fetch(url, { signal })
    if (!res.ok) continue
    const data = (await res.json()) as { parse?: { wikitext?: string } }
    const senses = data.parse?.wikitext ? parseSimpleWikitext(data.parse.wikitext) : []
    if (senses.length) return senses
  }
  return []
}

/* ---------- English Wiktionary (fallback when the Free Dictionary API has nothing) ---------- */

interface WkDefinition { definition?: string; examples?: string[] }
interface WkEntry { partOfSpeech?: string; language?: string; definitions?: WkDefinition[] }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

/** Wiktionary's definition HTML as plain text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) =>
      e[0] === '#' && e !== '#39' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? m,
    )
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseWiktionary(json: unknown, title: string): LookupResult | null {
  const entries = ((json as { en?: WkEntry[] } | null)?.en ?? []).filter(e => !e.language || e.language === 'English')
  const senses: Sense[] = []
  for (const e of entries) {
    for (const d of e.definitions ?? []) {
      const definition = htmlToText(d.definition ?? '')
      if (!definition) continue
      const example = d.examples?.map(htmlToText).find(Boolean)
      senses.push({ pos: (e.partOfSpeech ?? '').toLowerCase(), definition, example, source: 'wiktionary' })
    }
  }
  if (!senses.length) return null
  return {
    word: title,
    ipa: '',
    audioUrl: '',
    senses: senses.slice(0, 12),
    sourceUrl: `https://en.wiktionary.org/wiki/${encodeURIComponent(title)}`,
    license: 'CC BY-SA 4.0',
  }
}

export async function fetchWiktionary(word: string, signal?: AbortSignal): Promise<LookupResult | null> {
  for (const w of spellings(word)) {
    const res = await fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`, { signal })
    if (!res.ok) continue
    const r = parseWiktionary(await res.json(), w)
    if (r) return r
  }
  return null
}
