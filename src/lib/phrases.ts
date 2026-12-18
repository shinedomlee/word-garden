/**
 * Phrases and word combinations: phrasal verbs (look at), fixed expressions (last but not least),
 * group words (a herd of cows) and collocations (make a decision).
 *
 * What makes a combination hard is usually one word: look AT, a HERD of, MAKE a decision. That
 * word is the phrase's key word, and practice leaves it out for Chris to fill in.
 */
import { shuffle } from './util'

export const isPhrase = (text: string) => /\s/.test(text.trim())

export const phraseWords = (text: string) => text.trim().split(/\s+/)

/** Small words after a verb: look at, reach out, take care of. Also wrong choices for each other. */
export const PARTICLES = ['at', 'for', 'after', 'up', 'out', 'on', 'off', 'in', 'into', 'over', 'down', 'away', 'back', 'about', 'to', 'with', 'of', 'by', 'through', 'around']

/** Verbs that go with nouns in fixed pairs: make a decision, do homework, take a photo. */
export const PAIR_VERBS = ['make', 'do', 'take', 'have', 'get', 'give', 'keep', 'catch', 'pay', 'break', 'go', 'come', 'hold', 'tell', 'say', 'set', 'run', 'put', 'save', 'spend']

/**
 * Group words: a herd of cows, a bale of hay. Each has what it is used with and a meaning in plain words.
 * (Dictionaries have no entries for "a herd of", and "bale" alone first means something else.)
 */
const GROUP_LIST: [string, string, string][] = [
  ['herd', 'cows, cattle, elephants, deer', 'a large group of animals, like cows, that live and eat together'],
  ['flock', 'sheep, birds, geese', 'a group of sheep or birds that stay together'],
  ['pack', 'wolves, dogs, cards', 'a group of wolves or wild dogs that hunt together; also a set of playing cards'],
  ['school', 'fish, dolphins', 'a large group of fish swimming together'],
  ['swarm', 'bees, flies, insects', 'a large group of insects, like bees, flying together'],
  ['pride', 'lions', 'a group of lions that live together'],
  ['colony', 'ants, bats, penguins', 'a large group of animals, like ants, that live together in one place'],
  ['litter', 'puppies, kittens', 'the babies born to one mother animal at the same time'],
  ['pod', 'whales, dolphins', 'a small group of whales or dolphins'],
  ['gaggle', 'geese', 'a noisy group of geese'],
  ['troop', 'monkeys', 'a group of monkeys'],
  ['brood', 'chicks', 'a family of young birds hatched at the same time'],
  ['crowd', 'people', 'a large number of people together in one place'],
  ['team', 'players', 'a group of people who play or work together'],
  ['band', 'musicians', 'a group of people who play music together'],
  ['gang', 'thieves, robbers', 'a group of people, often criminals, who act together'],
  ['fleet', 'ships, cars', 'a group of ships or vehicles that belong together'],
  ['bale', 'hay, straw, cotton', 'a large bundle of hay, straw or cotton, pressed and tied tightly'],
  ['loaf', 'bread', 'bread shaped and baked in one piece'],
  ['slice', 'bread, cake, pizza', 'a thin, flat piece cut from something'],
  ['piece', 'cake, paper, advice', 'one part or one bit of something'],
  ['bunch', 'grapes, bananas, flowers, keys', 'a group of things of the same kind held or growing together'],
  ['bouquet', 'flowers', 'flowers arranged and tied together as a gift'],
  ['pair', 'shoes, socks, scissors', 'two things of the same kind used together'],
  ['set', 'keys, tools', 'a group of things that belong together'],
  ['bar', 'chocolate, soap', 'a solid block of something, longer than it is wide'],
  ['sheet', 'paper', 'one flat, thin piece of paper'],
  ['grain', 'rice, sand, salt', 'one tiny piece of rice, sand or salt'],
  ['drop', 'water, rain', 'a very small amount of liquid in a round shape'],
  ['pinch', 'salt', 'the small amount you can hold between your finger and thumb'],
  ['cup', 'tea, coffee', 'the amount a cup holds'],
  ['glass', 'milk, water, juice', 'the amount a glass holds'],
  ['bowl', 'soup, cereal, rice', 'the amount a bowl holds'],
  ['jar', 'honey, jam', 'a glass container with a lid, and what is in it'],
  ['carton', 'milk, eggs, juice', 'a cardboard box for food or drink, and what is in it'],
  ['tube', 'toothpaste', 'a long, soft container you squeeze'],
  ['box', 'matches, crayons, chocolates', 'a container with a lid, and what is in it'],
  ['bag', 'rice, chips, flour', 'a soft container, and what is in it'],
  ['bottle', 'water, milk', 'the amount a bottle holds'],
  ['stack', 'books, plates', 'a neat pile of things one on top of another'],
  ['pile', 'leaves, clothes, books', 'a number of things lying on top of each other'],
  ['bundle', 'sticks, clothes', 'things tied or wrapped together'],
  ['range', 'mountains', 'a line of mountains'],
  ['chain', 'islands, stores', 'a row of connected things or places'],
  ['string', 'pearls, beads', 'things threaded together on a string'],
  ['deck', 'cards', 'a full set of playing cards'],
  ['clap', 'thunder', 'one sudden loud sound of thunder'],
  ['gust', 'wind', 'a sudden strong rush of wind'],
  ['flash', 'lightning', 'a sudden bright light'],
  ['blade', 'grass', 'one long thin leaf of grass'],
  ['lump', 'sugar', 'a small solid piece of sugar'],
  ['ball', 'string, wool', 'string or wool wound into a round shape'],
]

export const GROUPS = new Map(GROUP_LIST.map(([noun, of, meaning]) => [noun, { of: of.split(', '), meaning }]))

/** Groups of animals or people (herd, flock, team). The rest are amounts and pieces (loaf, bar, cup). */
const LIVING = new Set(['herd', 'flock', 'pack', 'school', 'swarm', 'pride', 'colony', 'litter', 'pod', 'gaggle', 'troop', 'brood', 'crowd', 'team', 'band', 'gang'])

export interface GroupPhrase { noun: string; thing: string; of: string[]; meaning: string }

/** "a bale of", "herd of cows", "a herd of cattle" → the group word and what it is used with. */
export function groupPhrase(text: string): GroupPhrase | null {
  const m = text.trim().toLowerCase().match(/^(?:(?:a|an|the)\s+)?([a-z]+)\s+of(?:\s+([a-z' ]+))?$/)
  const g = m && GROUPS.get(m[1])
  if (!m || !g) return null
  return { noun: m[1], thing: m[2]?.trim() || g.of[0], of: g.of, meaning: g.meaning }
}

/**
 * The word that is hardest to remember: the group word (a HERD of), the small word after a verb
 * (look AT, take care OF), the verb of a pair (MAKE a decision), else the last word (not LEAST).
 */
export function defaultKey(text: string): number {
  const ws = phraseWords(text).map(w => w.toLowerCase())
  const group = ws.findIndex(w => GROUPS.has(w) && ws.includes('of'))
  if (group >= 0) return group
  const particles = ws.map((w, i) => (i > 0 && PARTICLES.includes(w) ? i : -1)).filter(i => i >= 0)
  if (particles.length && ws.length <= 4) return particles[particles.length - 1]
  if (ws.length >= 2 && PAIR_VERBS.includes(ws[0])) return 0
  return ws.length - 1
}

/** Plausible wrong words for the gap, or null when there is no good set (then Chris types the word). */
export function gapChoices(answer: string, rand: () => number = Math.random): string[] | null {
  const a = answer.toLowerCase()
  // Wrong choices come from the same family, so the choice is real: a ___ of sheep → flock, herd, pack, swarm.
  const groups = [...GROUPS.keys()].filter(g => LIVING.has(g) === LIVING.has(a))
  const pool = PARTICLES.includes(a) ? PARTICLES : PAIR_VERBS.includes(a) ? PAIR_VERBS : GROUPS.has(a) ? groups : null
  if (!pool) return null
  return shuffle([a, ...shuffle(pool.filter(w => w !== a), rand).slice(0, 3)], rand)
}
