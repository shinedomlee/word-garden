import type { FsrsCard } from './fsrs'

/** Hear it: sound → word. See it: word → meaning. Recall it: meaning → word. Use it: Chris writes a sentence, the AI checks it. */
export type Direction = 'hear' | 'see' | 'recall' | 'use'
export const DIRECTIONS: Direction[] = ['hear', 'see', 'recall', 'use']
export const DIRECTION_LABEL: Record<Direction, string> = { hear: 'Hear it', see: 'See it', recall: 'Recall it', use: 'Use it' }

export type WordStatus = 'inbox' | 'active' | 'paused'

/** Irregular forms: past tense (went), past participle (gone), plural (children). */
export type FormKind = 'past' | 'participle' | 'plural'
export const FORM_KINDS: FormKind[] = ['past', 'participle', 'plural']
export const FORM_LABEL: Record<FormKind, string> = { past: 'Past tense', participle: 'Past participle', plural: 'Plural' }
export interface WordForm {
  kind: FormKind
  /** The American English form. */
  value: string
  /** Other answers that also count (got for gotten). */
  alts: string[]
}
/** A word that is an irregular form of another: "went" is the past tense of "go". */
export interface FormLink {
  base: string
  /** Usually one; "bought" is both the past tense and the past participle of "buy". */
  kinds: FormKind[]
}

export interface Sense {
  pos: string
  definition: string
  example?: string
  source: 'wiktionary' | 'simple'
}

/** One meaning of a word. A word can have several; reviews take turns between them. */
export interface Meaning {
  pos: string
  definition: string
  /** The dictionary wording this meaning was based on, kept for credit. */
  originalDefinition: string
  /** A sentence that uses the word in this meaning. */
  example?: string
}

export interface Word {
  id: string
  word: string
  /** pos, definition and originalDefinition always mirror meanings[0]. */
  pos: string
  definition: string
  /** The dictionary wording the definition was based on, kept for credit. */
  originalDefinition: string
  /** All meanings Chris learns. Missing on words saved before meanings existed. */
  meanings?: Meaning[]
  examples: string[]
  metIn: string
  ipa: string
  audioUrl: string
  syllables: string[]
  stress: number
  altSpellings: string[]
  watchOut: string
  tags: string[]
  addedBy: string
  status: WordStatus
  mySentence: string
  hook: string
  sourceUrl: string
  /** Candidate senses kept while a word waits in the Inbox. */
  senses?: Sense[]
  /**
   * Set when this word is an irregular form Chris learns (went, mice). The meaning is the base
   * word's meaning, and the base word is shown with it to make the link.
   */
  formOf?: FormLink
  /**
   * For a phrase (look at, a herd of): which word is hardest to remember, by position.
   * Practice leaves this word out for Chris to fill in.
   */
  keyWord?: number
  /** Credit for example sentences taken from a source that asks for it (Tatoeba). */
  sentenceCredit?: string
  createdAt: Date
  updatedAt: Date
  introducedAt?: Date
}

export interface CardRec {
  id: string
  wordId: string
  direction: Direction
  fsrs: FsrsCard
  dueAt: Date
  /** Days until predicted recall falls to 90%. 0 for cards never reviewed. */
  strengthDays: number
  reps: number
  lapses: number
}

export type Grade = 1 | 2 | 3 | 4
export type AnswerFormat = 'choice' | 'typed' | 'flip' | 'cloze' | 'sentence'
export type SlipKind = 'double' | 'silent' | 'vowel' | 'other'

export interface ReviewRec {
  id: string
  cardId: string
  wordId: string
  direction: Direction
  at: Date
  grade: Grade
  correct: boolean
  /** false for in-session retries, which practise but do not reschedule. */
  graded: boolean
  answer: string
  ms: number
  hints: number
  format: AnswerFormat
  slip?: SlipKind
  device: string
}

export interface Settings {
  learner: string
  newPerDay: number
  /** A day with more reviews than this gets no new words. */
  reviewLimit: number
  /** How long one pomodoro of practice lasts (POMODORO_MINUTES). */
  sessionMinutes: number
  targetRecall: number
  voice: 'en-US' | 'en-GB'
  /** The AI model that checks sentences on this device; '' for the server's default. */
  checkerModel: string
  acceptBritish: boolean
  /** Use it needs the AI sentence checker, so it is chosen on each device and off until turned on. */
  directions: Record<Direction, boolean>
  addedBy: string
  installHintDismissed: boolean
}

/**
 * The days whose whole goal was done (day keys, kept on this device). Days before `since` are from before
 * daily goals, when any practice counted for the streak.
 */
export interface GoalDays { since: string; days: string[] }

/** What Settings offers for the daily amount of practice; stored values are kept within it. */
export const PRACTICE_RANGE = {
  newPerDay: { min: 0, max: 30, step: 1 },
  reviewLimit: { min: 20, max: 150, step: 10 },
} as const

/** The lengths a pomodoro can have. */
export const POMODORO_MINUTES = [10, 15, 20, 25] as const

export const DEFAULT_SETTINGS: Settings = {
  learner: 'Chris',
  newPerDay: 8,
  reviewLimit: 60,
  sessionMinutes: 15,
  targetRecall: 0.9,
  voice: 'en-US',
  checkerModel: '',
  acceptBritish: true,
  directions: { hear: true, see: true, recall: true, use: false },
  addedBy: 'Parent',
  installHintDismissed: false,
}
