import { describe, expect, it } from 'vitest'
import { checkOwnSentence, gradeForVerdict, hideWord, meaningOptions, rotate, wordsToHide, sentencesUsing, usesWord } from '../src/lib/wordUse'

describe('spotting the word in a sentence', () => {
  it('finds the word and its usual endings', () => {
    expect(usesWord('I caught a glimpse of the fox.', 'glimpse')).toBe(true)
    expect(usesWord('She glimpsed a deer in the woods.', 'glimpse')).toBe(true)
    expect(usesWord('We were glimpsing stars.', 'glimpse')).toBe(true)
    expect(usesWord('He stopped at the corner.', 'stop')).toBe(true)
    expect(usesWord('They are running home.', 'run')).toBe(true)
    expect(usesWord('She studied all night.', 'study')).toBe(true)
    expect(usesWord('I like apples.', 'glimpse')).toBe(false)
  })

  it('finds irregular forms of a base word', () => {
    expect(usesWord('Yesterday I went to the park.', 'go')).toBe(true)
    expect(usesWord('Two mice ran past.', 'mouse')).toBe(true)
  })

  it('finds phrases, with endings on the first word and without the article', () => {
    expect(usesWord('Can you look at my drawing?', 'look at')).toBe(true)
    expect(usesWord('She looked at the sky for a long time.', 'look at')).toBe(true)
    expect(usesWord('We saw the herd of elephants.', 'a herd of')).toBe(true)
    expect(usesWord('Last but not least, thank you.', 'last but not least')).toBe(true)
    expect(usesWord('Look over there at the dog.', 'look at')).toBe(false)
  })
})

describe('Tatoeba sentences for a word', () => {
  it('keeps sentences that use the word, without repeats, up to a limit', () => {
    const found = ['I caught a glimpse of him.', 'It is raining.', 'I caught a glimpse of him.', 'We glimpsed the sea from the train.', 'She glimpsed a fox.']
    expect(sentencesUsing('glimpse', found, [], 2)).toEqual(['I caught a glimpse of him.', 'We glimpsed the sea from the train.'])
    expect(sentencesUsing('glimpse', found, ['We glimpsed the sea from the train.'], 5)).toEqual(['I caught a glimpse of him.', 'She glimpsed a fox.'])
  })
})

describe("Chris's own sentence: instant checks", () => {
  const examples = ['I caught a glimpse of the fox.']

  it('accepts a real sentence that uses the word', () => {
    expect(checkOwnSentence('Through the window I got a glimpse of the snow.', 'glimpse', examples)).toEqual({ ok: true, problems: [] })
  })

  it('asks for the word, a longer sentence, own words, and more than the word repeated', () => {
    expect(checkOwnSentence('I saw a fox in the snow.', 'glimpse', examples).problems).toEqual(['missing-word'])
    expect(checkOwnSentence('A glimpse is short.', 'glimpse', examples).problems).toEqual(['too-short'])
    expect(checkOwnSentence('I caught a glimpse of the fox!', 'glimpse', examples).problems).toEqual(['copied'])
    expect(checkOwnSentence('glimpse glimpse glimpse glimpse glimpse', 'glimpse', examples).problems).toEqual(['repeated'])
    expect(checkOwnSentence('   ', 'glimpse', examples).problems).toEqual(['missing-word', 'too-short'])
  })
})

describe('grading a sentence', () => {
  it('turns the verdict into a grade', () => {
    expect(gradeForVerdict('correct')).toEqual({ grade: 3, correct: true })
    expect(gradeForVerdict('almost')).toEqual({ grade: 2, correct: true })
    expect(gradeForVerdict('wrong')).toEqual({ grade: 1, correct: false })
  })
})

describe('taking turns between sentences', () => {
  it('starts the list at a different place each review', () => {
    expect(rotate(['a', 'b', 'c'], 0)).toEqual(['a', 'b', 'c'])
    expect(rotate(['a', 'b', 'c'], 4)).toEqual(['b', 'c', 'a'])
    expect(rotate([], 3)).toEqual([])
  })
})

describe('adding Tatoeba sentences to a new word', () => {
  it('adds sentences that use the word, after the dictionary ones, with credit', async () => {
    const { blankDraft, withExamples } = await import('../src/lib/drafts')
    const { DEFAULT_SETTINGS } = await import('../src/lib/types')
    const { TATOEBA_CREDIT } = await import('../src/lib/sentences')
    const draft = { ...blankDraft('glimpse', DEFAULT_SETTINGS), meanings: [{ pos: 'noun', definition: 'a quick look', originalDefinition: '', example: 'I caught a glimpse of him.' }] }
    const found = ['I caught a glimpse of him.', 'It rained all day.', 'We glimpsed the sea.', 'She had a glimpse of the future.', 'A glimpse was enough.', 'He glimpsed a bear.', 'They glimpsed a ship.']
    const out = withExamples(draft, found)
    expect(out.examples).toEqual(['We glimpsed the sea.', 'She had a glimpse of the future.', 'A glimpse was enough.', 'He glimpsed a bear.'])
    expect(out.sentenceCredit).toBe(TATOEBA_CREDIT)
    expect(withExamples(draft, ['It rained all day.']).sentenceCredit).toBeUndefined()
  })
})

/* ---------- review findings (third-party review, 2026-11-30) ---------- */

describe('review: matching uses real word endings', () => {
  it('accepts real forms it used to reject', () => {
    expect(usesWord('I am using a pencil.', 'use')).toBe(true)
    expect(usesWord('The cat is lying on the bed.', 'lie')).toBe(true)
    expect(usesWord('The flowers are dying.', 'die')).toBe(true)
    expect(usesWord('Please pick it up now.', 'pick up')).toBe(true)
    expect(usesWord('Look the word up in the dictionary.', 'look up')).toBe(true)
    expect(usesWord('She was happier than ever.', 'happy')).toBe(true)
  })

  it('rejects other words that only start the same way', () => {
    expect(usesWord('We planted a tree.', 'play')).toBe(false)
    expect(usesWord('Give it to her.', 'here')).toBe(false)
    expect(usesWord('She came first.', 'fire')).toBe(false)
    expect(usesWord('My family is big.', 'fame')).toBe(false)
  })

  it('treats a phrase repeated over and over as not a sentence', () => {
    expect(checkOwnSentence('look at look at look at', 'look at', []).problems).toEqual(['repeated'])
  })

  it('stops a sentence that is too long before it reaches the checker', () => {
    expect(checkOwnSentence(`I caught a glimpse ${'of a very long story '.repeat(20)}`, 'glimpse', []).problems).toEqual(['too-long'])
  })
})

describe('review: one rule for examples, cloze and gaps', async () => {
  const { clozeOf, gapText } = await import('../src/lib/wordUse')
  const { allSentences } = await import('../src/lib/meanings')
  const { blankDraft, withExamples } = await import('../src/lib/drafts')
  const { DEFAULT_SETTINGS } = await import('../src/lib/types')

  it('blanks the word or its form, and phrases with a changed first word', () => {
    expect(clozeOf('He glimpsed a fox.', 'glimpse')).toBe('He _____ a fox.')
    expect(clozeOf('Two harbors met.', 'harbor')).toBe('Two _____ met.')
    expect(clozeOf('A quick look at a fox.', 'glimpse')).toBeNull()
    expect(clozeOf('She looked at the sky.', 'look at')).toBe('She _____ the sky.')
  })

  it('makes gaps from changed forms, with the form as the answer', () => {
    expect(gapText('look at', 1, ['She looked at the sky.'])).toEqual({ text: 'She looked _____ the sky.', answer: 'at' })
    expect(gapText('pick up', 1, ['Please pick it up now.'])).toEqual({ text: 'Please pick it _____ now.', answer: 'up' })
    expect(gapText('make a decision', 0, ['They made a decision yesterday.'])).toEqual({ text: 'They _____ a decision yesterday.', answer: 'made' })
    expect(gapText('a herd of', 1, ['We saw the herd of cows.'])).toEqual({ text: 'We saw the _____ of cows.', answer: 'herd' })
  })

  it('practises every example sentence the word keeps', () => {
    const draft = withExamples({ ...blankDraft('look at', DEFAULT_SETTINGS), meanings: [{ pos: 'verb', definition: 'to watch', originalDefinition: '' }] }, ['She looked at the sky.', 'He studied hard.'])
    expect(draft.examples).toEqual(['She looked at the sky.'])
    expect(allSentences({ ...draft, mySentence: '' })).toEqual(['She looked at the sky.'])
  })
})

describe('a meaning shown while the word is hidden does not give the word away', () => {
  it('blanks the word, its forms and a phrase in the meaning', () => {
    expect(hideWord('If there is an outbreak, a disease suddenly appears in an area and spreads.', 'outbreak'))
      .toBe('If there is an _____, a disease suddenly appears in an area and spreads.')
    expect(hideWord('Outbreaks of a disease spread quickly.', 'outbreak')).toBe('_____ of a disease spread quickly.')
    expect(hideWord('If you glimpse something, you see it very briefly.', 'glimpse')).toBe('If you _____ something, you see it very briefly.')
    expect(hideWord('If you look at something, you turn your eyes toward it.', 'look at')).toBe('If you _____ something, you turn your eyes toward it.')
    expect(hideWord('Children love it when a child laughs.', 'child')).toBe('_____ love it when a _____ laughs.')
    expect(hideWord("The outbreak's cause was water.", 'outbreak')).toBe('The _____ cause was water.')
    expect(hideWord('He went home, and now he has gone.', 'go')).toBe('He _____ home, and now he has _____.')
  })

  it('leaves a meaning without the word as it is', () => {
    expect(hideWord('a sudden start of a disease', 'outbreak')).toBe('a sudden start of a disease')
    expect(hideWord('', 'outbreak')).toBe('')
  })
})

describe('review: hiding the word in a meaning, every way it can show', () => {
  it('blanks a phrase every time, and leaves longer words alone', () => {
    expect(hideWord('If you look at something, you look at it closely.', 'look at')).toBe('If you _____ something, you _____ it closely.')
    expect(hideWord('An artist can restart the art class.', 'art')).toBe('An artist can restart the _____ class.')
  })

  it("hides a phrase's key word and the word's other spellings", () => {
    expect(wordsToHide({ word: 'a cup of', altSpellings: [] })).toEqual(['a cup of', 'cup'])
    expect(wordsToHide({ word: 'color', altSpellings: ['colour'] })).toEqual(['color', 'colour'])
    expect(hideWord('the amount a cup holds', wordsToHide({ word: 'a cup of', altSpellings: [] }))).toBe('the amount a _____ holds')
    expect(hideWord('the colour of the sky', wordsToHide({ word: 'color', altSpellings: ['colour'] }))).toBe('the _____ of the sky')
    // A particle is matched exactly: "up" is hidden, "upper" and "only" are not.
    expect(hideWord('to lift it up to the upper shelf, only once', wordsToHide({ word: 'pick up', altSpellings: [] }))).toBe('to lift it _____ to the upper shelf, only once')
  })
})

describe('review: choices for "What does it mean?" do not point to the answer', () => {
  const target = { word: 'outbreak', altSpellings: [], definition: 'If there is an outbreak, a disease suddenly appears.' }
  const other = (word: string, definition: string) => ({ word, altSpellings: [], definition })

  it('picks wrong options that also have a blank when the right one has one', () => {
    const opts = meaningOptions(target, [
      other('crowd', 'a large group of people'),
      other('glimpse', 'If you glimpse something, you see it briefly.'),
      other('storm', 'a time of strong wind and rain'),
      other('harvest', 'When you harvest crops, you gather them.'),
      other('shiver', 'If you shiver, you shake because you are cold.'),
    ])
    expect(opts).toHaveLength(4)
    expect(opts.every(o => o.label.includes('_____'))).toBe(true)
    expect(opts.find(o => o.correct)).toEqual({ label: 'If there is an _____, a disease suddenly appears.', full: target.definition, correct: true })
  })

  it('picks wrong options without a blank when the right one has none', () => {
    const plain = { ...target, definition: 'a sudden start of a disease' }
    const opts = meaningOptions(plain, [other('glimpse', 'If you glimpse something, you see it briefly.'), other('crowd', 'a large group of people'), other('storm', 'a time of strong wind and rain'), other('rain', 'water falling from clouds')])
    expect(opts.every(o => !o.label.includes('_____'))).toBe(true)
  })

  it('never offers a wrong option that names the word, or two that read the same', () => {
    const opts = meaningOptions({ word: 'harbor', altSpellings: [], definition: 'A harbor is a place where boats stay.' }, [
      other('epidemic', 'when an outbreak of a harbor illness spreads'),
      other('port', 'A port is a place where boats stay.'),
      other('dock', 'A dock is a platform where boats load.'),
      other('pier', 'A pier is a walkway over water.'),
    ])
    expect(opts.map(o => o.full)).toEqual(['A harbor is a place where boats stay.', 'A dock is a platform where boats load.', 'A pier is a walkway over water.'])
  })

  it('uses others rather than too few options when not enough match', () => {
    const opts = meaningOptions(target, [other('crowd', 'a large group of people'), other('storm', 'a time of strong wind and rain'), other('glimpse', 'If you glimpse something, you see it briefly.')])
    expect(opts).toHaveLength(4)
    expect(opts[1].full).toBe('If you glimpse something, you see it briefly.')
  })
})
