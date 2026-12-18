/**
 * Common irregular verbs and plural nouns, used to suggest forms when a word is added.
 * American English first; after a slash come other forms that also count.
 * "-" means that form is regular (proved), so it is not suggested.
 */
import { FORM_KINDS, FORM_LABEL, type FormKind, type FormLink, type WordForm } from './types'
import { shuffle } from './util'

const VERBS = `
arise arose arisen|awake awoke awoken|be was/were been|bear bore born/borne|beat beat beaten|become became become
begin began begun|bend bent bent|bet bet bet|bind bound bound|bite bit bitten|bleed bled bled|blow blew blown
break broke broken|breed bred bred|bring brought brought|broadcast broadcast broadcast|build built built|burst burst burst
buy bought bought|cast cast cast|catch caught caught|choose chose chosen|cling clung clung|come came come|cost cost cost
creep crept crept|cut cut cut|deal dealt dealt|dig dug dug|dive dove/dived dived|do did done|draw drew drawn
drink drank drunk|drive drove driven|eat ate eaten|fall fell fallen|feed fed fed|feel felt felt|fight fought fought
find found found|fit fit/fitted fit/fitted|flee fled fled|fling flung flung|fly flew flown|forbid forbade forbidden
forecast forecast forecast|forget forgot forgotten/forgot|forgive forgave forgiven|freeze froze frozen|get got gotten/got
give gave given|go went gone|grind ground ground|grow grew grown|hang hung hung|have had had|hear heard heard
hide hid hidden|hit hit hit|hold held held|hurt hurt hurt|keep kept kept|kneel knelt/kneeled knelt/kneeled|know knew known
lay laid laid|lead led led|leave left left|lend lent lent|let let let|lie lay lain|light lit/lighted lit/lighted
lose lost lost|make made made|mean meant meant|meet met met|mistake mistook mistaken|overcome overcame overcome
pay paid paid|prove - proven/proved|put put put|quit quit quit|read read read|ride rode ridden|ring rang rung
rise rose risen|run ran run|say said said|see saw seen|seek sought sought|sell sold sold|send sent sent|set set set
sew - sewn/sewed|shake shook shaken|shine shone/shined shone/shined|shoot shot shot|show - shown/showed
shrink shrank/shrunk shrunk|shut shut shut|sing sang sung|sink sank/sunk sunk|sit sat sat|sleep slept slept|slide slid slid
speak spoke spoken|speed sped/speeded sped/speeded|spend spent spent|spin spun spun|spit spit/spat spit/spat
split split split|spread spread spread|spring sprang/sprung sprung|stand stood stood|steal stole stolen|stick stuck stuck
sting stung stung|stink stank/stunk stunk|stride strode stridden|strike struck struck/stricken|string strung strung
swear swore sworn|sweep swept swept|swell - swollen/swelled|swim swam swum|swing swung swung|take took taken
teach taught taught|tear tore torn|tell told told|think thought thought|throw threw thrown|thrust thrust thrust
tread trod trodden/trod|understand understood understood|undo undid undone|upset upset upset|wake woke woken
wear wore worn|weave wove woven|weep wept wept|win won won|wind wound wound|withdraw withdrew withdrawn
wring wrung wrung|write wrote written`

const NOUNS = `
child children|man men|woman women|person people|foot feet|tooth teeth|goose geese|mouse mice|louse lice|ox oxen
die dice|leaf leaves|loaf loaves|knife knives|wife wives|life lives|wolf wolves|half halves|calf calves|shelf shelves
thief thieves|elf elves|self selves|scarf scarves/scarfs|hoof hooves/hoofs|sheep sheep|deer deer|fish fish/fishes
moose moose|series series|species species|aircraft aircraft|salmon salmon|trout trout|cactus cacti/cactuses
fungus fungi/funguses|nucleus nuclei|radius radii|stimulus stimuli|alumnus alumni|crisis crises|analysis analyses
thesis theses|oasis oases|axis axes|basis bases|diagnosis diagnoses|hypothesis hypotheses|parenthesis parentheses
phenomenon phenomena|criterion criteria|bacterium bacteria|curriculum curricula/curriculums|medium media/mediums
datum data|appendix appendices/appendixes|index indices/indexes|matrix matrices|vertebra vertebrae|larva larvae
antenna antennae/antennas`

function form(kind: FormKind, cell: string | undefined): WordForm | null {
  if (!cell || cell === '-') return null
  const [value, ...alts] = cell.split('/')
  return { kind, value, alts }
}

function table(src: string, kinds: FormKind[]): Map<string, WordForm[]> {
  const out = new Map<string, WordForm[]>()
  for (const row of src.split(/[|\n]/).map(r => r.trim()).filter(Boolean)) {
    const [base, ...cells] = row.split(/\s+/)
    out.set(base, kinds.map((k, i) => form(k, cells[i])).filter((f): f is WordForm => !!f))
  }
  return out
}

const VERB_FORMS = table(VERBS, ['past', 'participle'])
const NOUN_FORMS = table(NOUNS, ['plural'])

/** Which parts of speech each form belongs to. */
const FORM_POS: Record<FormKind, RegExp> = { past: /verb/, participle: /verb/, plural: /noun/ }

/**
 * Irregular forms known for a word. With parts of speech (from the meanings Chris learns),
 * only fitting forms are returned: "bear" the animal gets no verb forms.
 */
export function suggestForms(word: string, pos: string[] = []): WordForm[] {
  const w = word.trim().toLowerCase()
  const all = [...(VERB_FORMS.get(w) ?? []), ...(NOUN_FORMS.get(w) ?? [])]
  const known = pos.map(p => p.toLowerCase()).filter(Boolean)
  if (!known.length) return all.map(f => ({ ...f, alts: [...f.alts] }))
  return all.filter(f => known.some(p => FORM_POS[f.kind].test(p) && !(f.kind === 'plural' && /proper/.test(p)))).map(f => ({ ...f, alts: [...f.alts] }))
}

let reverse: Map<string, FormLink[]> | null = null

/** What a word is an irregular form of: "went" → go (past tense). Usually nothing, sometimes two words. */
export function baseOf(word: string): FormLink[] {
  if (!reverse) {
    reverse = new Map()
    for (const [base, forms] of [...VERB_FORMS, ...NOUN_FORMS]) {
      for (const f of forms) {
        for (const v of [f.value, ...f.alts]) {
          if (v === base) continue
          const list = reverse.get(v) ?? []
          const hit = list.find(x => x.base === base)
          if (hit) { if (!hit.kinds.includes(f.kind)) hit.kinds.push(f.kind) } else list.push({ base, kinds: [f.kind] })
          reverse.set(v, list)
        }
      }
    }
  }
  return (reverse.get(word.trim().toLowerCase()) ?? []).map(x => ({ base: x.base, kinds: [...x.kinds] }))
}

/** The word has irregular forms of its own (go, child), so it is a base word, not only a form. */
export const hasForms = (word: string) => suggestForms(word).length > 0

const kindsText = (kinds: FormKind[]) => FORM_KINDS.filter(k => kinds.includes(k)).map(k => FORM_LABEL[k].toLowerCase()).join(' and ')

/** "past tense of “go”", "past tense and past participle of “buy”". */
export const linkText = (l: FormLink) => `${kindsText(l.kinds)} of “${l.base}”`

/** A frame that shows how the form is used. */
export function formFrame(l: FormLink): string {
  if (l.kinds.includes('past')) return 'Yesterday, I _____.'
  if (l.kinds.includes('participle')) return 'I have _____.'
  return `one ${l.base}, two _____`
}

/** "go · went · gone": the base word and its irregular forms. */
export function formChain(base: string): string {
  return [...new Set([base, ...FORM_KINDS.flatMap(k => suggestForms(base).filter(f => f.kind === k).map(f => f.value))])].join(' · ')
}

/** The forms Chris could also learn for a base word, one entry per spelling ("bought" covers two kinds). */
export function formsToLearn(base: string, pos: string[] = []): { value: string; kinds: FormKind[]; alts: string[] }[] {
  const out: { value: string; kinds: FormKind[]; alts: string[] }[] = []
  for (const f of suggestForms(base, pos)) {
    if (f.value === base.trim().toLowerCase()) continue
    const hit = out.find(x => x.value === f.value)
    if (hit) hit.kinds.push(f.kind)
    else out.push({ value: f.value, kinds: [f.kind], alts: [...f.alts] })
  }
  return out
}

/**
 * Choices for "What is “went”?": the true link and three false ones, such as the other form of the
 * same word ("past participle of “go”") or the same form of other words ("past tense of “give”").
 */
export function linkChoices(word: string, link: FormLink, rand: () => number = Math.random): { label: string; correct: boolean }[] {
  const truth = new Set(baseOf(word).flatMap(l => l.kinds.map(k => `${l.base}|${k}`)))
  const isTrue = (base: string, kinds: FormKind[]) => kinds.some(k => truth.has(`${base}|${k}`))
  const verb = !link.kinds.includes('plural')
  const sameWord = (verb ? (['past', 'participle'] as FormKind[]) : []).filter(k => !link.kinds.includes(k) && !isTrue(link.base, [k]))
    .map(k => ({ base: link.base, kinds: [k] }))
  const others = shuffle([...(verb ? VERB_FORMS : NOUN_FORMS).keys()], rand)
    .filter(b => b !== link.base && !isTrue(b, link.kinds))
    .map(b => ({ base: b, kinds: link.kinds }))
  const wrong = [...sameWord.slice(0, 1), ...others].slice(0, 3)
  return shuffle([{ label: linkText(link), correct: true }, ...wrong.map(l => ({ label: linkText(l), correct: false }))], rand)
}
