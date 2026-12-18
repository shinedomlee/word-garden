import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { buildTodayPlan, checkGoal, dropPomodoro, emptiedGoal, finishPomodoro, getPomodoro, noteChecker, stageAnswer, stageOp, startPomodoro, type TodayPlan } from '../lib/db'
import { canResume, clockText, goalAfterText, goalLeft, isEarned, losesWork, minutesDone, practiceSummary, tally, workText, type Pomodoro, type SummaryItem } from '../lib/pomodoro'
import { dropUseSteps, firstCheckDirection, insertRetry, retryLimit, wrapUpSteps, type DayGoal, type Step } from '../lib/session'
import { checkTyped, classifySlip, lookAlikes, rateChoice, rateTyped, type TypedCheck } from '../lib/grading'
import { playWord, speak, stopSounds } from '../lib/audio'
import { BEAT_MS, browserMemory, practiceBeat } from '../lib/restart'
import { endOfDay, shuffle, whenText } from '../lib/util'
import { DIRECTION_LABEL, type AnswerFormat, type CardRec, type Direction, type Grade, type Settings, type SlipKind, type Word } from '../lib/types'
import { DIRECTION_ICON, FormLinkLine, GRADE_LABEL, Icon, MeaningList, Modal, NO_TYPING_HELP, PhraseText, Syllables, useStreak } from '../ui'
import { usePracticeClock } from '../usePracticeClock'
import { defaultKey, gapChoices, isPhrase } from '../lib/phrases'
import { formFrame, linkChoices, linkText } from '../lib/irregular'
import { allSentences, meaningIndexFor, meaningsOf, sentencesFor } from '../lib/meanings'
import { normalize } from '../lib/grading'
import { checkInputFor, fitsChecker, requestSentenceCheck, sessionChecker, type SentenceChecks, type SentenceVerdict } from '../lib/sentenceCheck'
import { CHECK_LIMITS } from '../lib/shared'
import { checkOwnSentence, clozeOf, gapText, gradeForVerdict, hideWord, meaningOptions, PROBLEM_TEXT, rotate, wordsToHide, type SentenceProblem } from '../lib/wordUse'

interface Answer { grade: Grade; correct: boolean; answer: string; ms: number; hints: number; format: AnswerFormat; slip?: SlipKind; meaning?: number }
interface Outcome { updated: CardRec; retryQueued: boolean; graded: boolean; correct: boolean }
type OnAnswer = (a: Answer) => Promise<Outcome>
/** What a finished pomodoro saved, and what is left of the day's goal (null when that could not be worked out). */
interface Finished { pomodoro: Pomodoro; items: SummaryItem[]; goal: DayGoal | null }

/* ---------- helpers ---------- */

const withStop = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

/** A word is asked once a day, so anything due again today really comes back tomorrow. */
const backText = (due: Date, now: Date) => (due <= endOfDay(now) ? 'tomorrow' : whenText(due, now))

/** Other words to use as wrong options, preferring the same part of speech. Never another meaning of the same word. */
function distractors(word: Word, all: Word[], key: 'definition' | 'word', pos = word.pos, n = 3): Word[] {
  const own = new Set(meaningsOf(word).map(m => m.definition))
  const pool = all.filter(w => w.id !== word.id && w.definition && w.word.toLowerCase() !== word.word.toLowerCase() && !own.has(w.definition))
  const samePos = shuffle(pool.filter(w => w.pos === pos))
  const rest = shuffle(pool.filter(w => w.pos !== pos))
  const seen = new Set<string>()
  return [...samePos, ...rest].filter(w => (seen.has(w[key]) ? false : (seen.add(w[key]), true))).slice(0, n)
}

type Format = 'typed' | 'meaning-choice' | 'link-choice' | 'cloze-choice' | 'spelling-choice' | 'flip' | 'gap' | 'sentence'

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function formatFor(step: Extract<Step, { kind: 'review' | 'retry' }>, card: CardRec, word: Word, all: Word[]): Format {
  // Use it: Chris writes a sentence of their own and the checker reads it.
  if (step.direction === 'use') return 'sentence'
  // Phrases: recall means filling in the key word (look ___ the picture); hearing means typing the whole phrase.
  if (isPhrase(word.word) && step.direction === 'recall') return 'gap'
  if (isPhrase(word.word) && step.direction === 'hear') return 'typed'
  const young = card.strengthDays < 7
  if (step.direction === 'see') {
    // An irregular form is recognized by its link: "went" → past tense of "go".
    if (word.formOf && (step.kind === 'retry' || (step.kind === 'review' && step.check) || young)) return 'link-choice'
    const enough = distractors(word, all, 'definition').length >= 3
    if (step.kind === 'retry' || (step.kind === 'review' && step.check) || young) return enough ? 'meaning-choice' : 'flip'
    if (card.reps % 5 === 4 && enough && allSentences(word).some(s => clozeOf(s, word.word))) return 'cloze-choice'
    return 'flip'
  }
  if (step.direction === 'hear' && card.lapses >= 4) return 'spelling-choice'
  return 'typed'
}

/* ---------- session ---------- */

export function Session({ settings, onExit, onGarden, onAnother }: { settings: Settings; onExit: () => void; onGarden: () => void; onAnother: () => void }) {
  const [pomodoro, setPomodoro] = useState<Pomodoro | null>(null)
  const clock = usePracticeClock(pomodoro)
  const [steps, setSteps] = useState<Step[] | null>(null)
  /** Use it is on, but the sentence checker could not be reached when practice started. */
  const [noChecker, setNoChecker] = useState(false)
  /** Use-it cards left for another day because the checker stopped answering. */
  const [sentencesWaiting, setSentencesWaiting] = useState(0)
  /** Each step keeps the question type and turn it started with, even after its card is rescheduled. */
  const formats = useRef(new Map<number, { format: Format; turn: number }>())
  const [words, setWords] = useState<Map<string, Word>>(new Map())
  const [cards, setCards] = useState<Map<string, CardRec>>(new Map())
  const [index, setIndex] = useState(0)
  /** The next step is being worked out, so a second tap on Next does nothing. */
  const moving = useRef(false)
  /** Chris tapped Leave with work that would be lost: the pomodoro as it stands. */
  const [leaving, setLeaving] = useState<Pomodoro | null>(null)
  const [finished, setFinished] = useState<Finished | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)

  useEffect(() => {
    let live = true
    void (async () => {
      const checker = await sessionChecker(settings.directions.use)
      if (!live) return
      const p = await startPomodoro(settings.sessionMinutes)
      if (settings.directions.use) await noteChecker(checker)
      const today = await plan(p)
      if (!live) return
      const first = today.plan.steps
      setNoChecker(settings.directions.use && !checker)
      setPomodoro(p)
      show(today)
      if (first.length || !p.ops.length) setSteps(first)
      if (first.length) return
      if (p.ops.length) return await finish(p.id)
      await dropPomodoro(p.id)
      await checkGoal() // only sentences were left, and the checker cannot be reached: the day is done
    })().catch(e => stop('ended', e))
    return () => { live = false }
  }, [])

  // A sound still loading from the server belongs to the card it was asked on: drop it when the card
  // changes or practice ends. (React runs this before the next card's own sound starts.)
  useEffect(() => () => stopSounds(), [index])

  // Back on screen on a later day: a pomodoro belongs to the day it started.
  useEffect(() => {
    if (!pomodoro || finished || problem) return
    const back = () => { if (document.visibilityState === 'visible') void endIfOld().catch(e => stop('ended', e)) }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [pomodoro, finished, problem])

  // While a card is on screen, say so every few seconds: a page reloaded from here is taken back to practice.
  // Leaving practice ends that note (App does it); so does the last screen or a stop. An error that unmounts
  // this screen does not: the note is what lets the next start tell it from a normal exit.
  const onScreen = !!pomodoro && !!steps?.[index] && !finished && !problem
  const wasOnScreen = useRef(false)
  useEffect(() => {
    const memory = browserMemory()
    if (!onScreen) {
      if (wasOnScreen.current) practiceBeat(memory, Date.now(), false)
      return
    }
    wasOnScreen.current = true
    const beat = () => practiceBeat(memory, Date.now(), true)
    beat()
    const timer = window.setInterval(beat, BEAT_MS)
    return () => window.clearInterval(timer)
  }, [onScreen])

  const allWords = useMemo(() => Array.from(words.values()).filter(w => w.status !== 'inbox'), [words])

  const stop = (why: Problem, e: unknown) => {
    console.error(`pomodoro: ${why === 'save' ? 'could not be saved' : 'cannot go on'}`, e)
    setProblem(why)
  }
  /**
   * Waits for a change to the running pomodoro. If it was not kept, practice stops and says so: the card is
   * off the screen then, so whatever waits for the change must not go on.
   */
  const kept = <T,>(change: Promise<T>) => new Promise<T>(done => void change.then(done, e => stop('ended', e)))
  /** This pomodoro as it stands now, or null when it was ended in another window. */
  const mine = async (): Promise<Pomodoro | null> => {
    const p = await getPomodoro()
    return p && p.id === pomodoro?.id ? { ...p, activeMs: clock.now() } : null
  }

  /** The cards for the rest of a pomodoro, with the garden as it stands in it. */
  const plan = (p: Pomodoro) => buildTodayPlan(undefined, { pomodoro: p })
  const show = (today: TodayPlan) => {
    setWords(new Map(today.words.map(w => [w.id, w])))
    setCards(new Map(today.cards.map(c => [c.id, c])))
  }

  /** Saves the pomodoro into the garden and shows the last screen. */
  const finish = async (id = pomodoro!.id) => {
    setLeaving(null)
    try {
      const saved = await finishPomodoro(id)
      if (!saved) return stop('ended', 'already finished or left')
      const goal = await checkGoal()
      setProblem(null)
      setFinished({ pomodoro: saved.pomodoro, items: practiceSummary(saved.pomodoro.ops, saved.cards), goal })
    } catch (e) {
      stop('save', e)
    }
  }

  /** Leaves practice. sure: Chris has seen that this pomodoro will not be saved. */
  const leave = async (sure: boolean) => {
    if (finished || problem) return onExit()
    try {
      const p = await mine()
      if (p && losesWork(p) && !sure) return setLeaving(p)
      // Time is up, perhaps while the question was open: it is saved, not thrown away.
      if (p?.ops.length && isEarned(p)) return await finish()
      if (p) await dropPomodoro(p.id)
    } catch (e) {
      console.error('pomodoro: could not be ended', e)
    }
    onExit()
  }

  const endIfOld = async () => {
    const p = await mine()
    if (!p || canResume(p, new Date())) return
    if (await emptiedGoal(p)) return finish(p.id)
    await dropPomodoro(p.id)
    if (!p.ops.length) return onExit()
    setLeaving(null)
    setProblem('old')
  }

  /** Moves to the next step of `cur` (the session's steps, or a changed copy of them). */
  const advance = async (cur: Step[]) => {
    if (moving.current) return
    moving.current = true
    try {
      const at = index + 1
      const timeUp = isEarned({ minutes: pomodoro!.minutes, activeMs: clock.now() })
      const left = timeUp ? wrapUpSteps(cur, at) : cur
      if (at < left.length) {
        setSteps(left)
        return setIndex(at)
      }
      // Out of cards with time left: more of today's cards, if there are any.
      const p = timeUp ? null : await mine()
      const more = p && (await plan(p))
      if (!more?.plan.steps.length) return await finish()
      show(more)
      setSteps([...left, ...more.plan.steps])
      setIndex(at)
    } catch (e) {
      stop('ended', e)
    } finally {
      moving.current = false
    }
  }
  const next = () => void advance(steps!)

  const answer = (s: Extract<Step, { kind: 'review' | 'retry' }>): OnAnswer => async a => {
    const graded = s.kind === 'review'
    const { meaning, ...rec } = a
    const updated = await kept(stageAnswer(pomodoro!.id, cards.get(s.cardId)!, { graded, ...rec }, clock.now()))
    setCards(m => new Map(m).set(updated.id, updated))
    let retryQueued = false
    if (!a.correct) {
      const attempt = s.kind === 'retry' ? s.attempt + 1 : 1
      if (attempt <= retryLimit(s.direction)) {
        setSteps(cur => insertRetry(cur!, index, { kind: 'retry', wordId: s.wordId, cardId: s.cardId, direction: s.direction, attempt, meaning }))
        retryQueued = true
      }
    }
    return { updated, retryQueued, graded, correct: a.correct }
  }

  const meetDone = async (word: Word, own: string) => {
    if (moving.current) return
    moving.current = true
    const met = { own: own.trim(), at: new Date() }
    await kept(stageOp(pomodoro!.id, { kind: 'meet', wordId: word.id, checkDir: firstCheckDirection(settings), ...met }, clock.now()))
    moving.current = false
    setWords(m => new Map(m).set(word.id, { ...word, mySentence: met.own, introducedAt: met.at }))
    next()
  }

  /** A good sentence of Chris's own is kept with the word (shown in Meet and synced to Notion). */
  const keepSentence = (word: Word) => (text: string) => {
    if (!word.mySentence) void kept(stageOp(pomodoro!.id, { kind: 'sentence', wordId: word.id, text }, clock.now()))
  }

  if (!steps && !finished && !problem) return <div className="session"><div /><div className="sess-body"><p className="sub center">Getting today's cards ready…</p></div></div>

  const step = steps?.[index]
  let body: ReactNode = null
  if (problem) {
    body = <PracticeStopped problem={problem} onRetry={() => void finish()} onExit={onExit} />
  } else if (finished) {
    body = <Summary done={finished} minutes={settings.sessionMinutes} words={words} sentencesWaiting={sentencesWaiting} onExit={onExit} onGarden={onGarden} onAnother={onAnother} />
  } else if (!step) {
    body = (
      <div className="scr card empty">
        <p className="big">Nothing to practice right now</p>
        <p className="sub">{noChecker ? "Everything else is done for today. Come back tomorrow." : 'Every word is watered. Add new words, or come back tomorrow.'}</p>
        <button type="button" className="btn primary" onClick={onExit}>Back to Today</button>
      </div>
    )
  } else {
    const word = words.get(step.wordId)
    if (!word) {
      body = <button type="button" className="btn" onClick={next}>Skip a removed word</button>
    } else if (step.kind === 'meet') {
      body = <MeetStep key={index} word={word} onNext={own => void meetDone(word, own)} />
    } else {
      const card = cards.get(step.cardId)!
      const chosen = formats.current.get(index) ?? { format: formatFor(step, card, word, allWords), turn: card.reps }
      formats.current.set(index, chosen)
      const { format, turn } = chosen
      // The checker cannot answer: this card and today's other Use-it cards keep their schedule and wait for another day.
      const sentencesWait = async () => {
        if (moving.current) return
        moving.current = true
        await kept(noteChecker(false))
        moving.current = false
        const dropped = dropUseSteps(steps!, index)
        setSentencesWaiting(n => n + dropped.waited)
        void advance(dropped.steps)
      }
      const k = `${index}-${step.cardId}`
      const common = { word, card, turn, onAnswer: answer(step), onNext: next, meaning: step.kind === 'retry' ? step.meaning : undefined }
      const label = (
        <p className="label">
          <Icon name={DIRECTION_ICON[step.direction]} className="sm" />
          {format === 'gap' ? 'Fill the gap' : DIRECTION_LABEL[step.direction]} · {step.kind === 'retry' ? 'one more try' : step.kind === 'review' && step.check ? 'first check of a new word' : card.reps === 0 ? 'first time' : 'review'}
        </p>
      )
      if (format === 'sentence') body = <SentenceStep key={k} {...common} label={label} model={settings.checkerModel} onWait={() => void sentencesWait()} onKeep={keepSentence(word)} />
      else if (format === 'gap') body = <GapStep key={k} {...common} label={label} />
      else if (format === 'typed') body = <TypedStep key={k} {...common} label={label} direction={step.direction} settings={settings} />
      else if (format === 'flip') body = <FlipStep key={k} {...common} label={label} />
      else body = <ChoiceStep key={k} {...common} label={label} format={format} all={allWords} />
    }
  }

  const shown = pomodoro && { minutes: pomodoro.minutes, activeMs: clock.shownMs }
  const running = !finished && !problem && !!step && !!shown
  return (
    <div className="session">
      <div className="sess-head">
        <button type="button" className="icon-btn plain" onClick={() => void leave(false)} aria-label="Leave practice"><Icon name="x" /></button>
        <div className="bar" aria-hidden="true"><i style={{ width: `${running ? Math.min(100, (shown.activeMs / 600) / shown.minutes) : 100}%` }} /></div>
        <span className="sub">{running ? clockText(shown) : 'Done'}</span>
      </div>
      <div className="sess-body">
        {noChecker && index === 0 && !finished && !problem && <p className="notice">The sentence checker can't be reached right now, so today's Use-it cards wait for another day.</p>}
        {body}
      </div>
      {leaving && <LeaveQuestion pomodoro={leaving} onStay={() => setLeaving(null)} onLeave={() => void leave(true)} />}
    </div>
  )
}

/** Leaving early throws this pomodoro away, so Chris is asked first. */
function LeaveQuestion({ pomodoro, onStay, onLeave }: { pomodoro: Pomodoro; onStay: () => void; onLeave: () => void }) {
  return (
    <Modal label="Leave this pomodoro?" describedBy="leave-text" onClose={onStay}>
      <p className="h2">Leave this pomodoro?</p>
      <p id="leave-text">You've done {minutesDone(pomodoro)} of {pomodoro.minutes} minutes. If you leave now, this pomodoro <b>won't be saved</b>, and you lose {workText(tally(pomodoro.ops))}.</p>
      <div className="row-end">
        <button type="button" className="btn" onClick={onLeave}>Leave without saving</button>
        <button type="button" className="btn primary" data-focus onClick={onStay}>Keep going</button>
      </div>
    </Modal>
  )
}

/**
 * save: the finished pomodoro could not be written. ended: the running one is gone or cannot take answers.
 * old: the app was left open in the middle of it until another day.
 */
type Problem = 'save' | 'ended' | 'old'
const STOPPED: Record<Problem, { title: string; text: string }> = {
  save: { title: "This pomodoro isn't saved yet", text: 'Something went wrong while saving. Your answers are still on this device.' },
  ended: { title: "This pomodoro can't go on", text: 'It was ended in another window, or this device could not store an answer.' },
  old: { title: 'This pomodoro is from another day', text: "It wasn't finished that day, so it wasn't saved. You can start a new one." },
}

function PracticeStopped({ problem, onRetry, onExit }: { problem: Problem; onRetry: () => void; onExit: () => void }) {
  return (
    <div className="scr card empty" role="alert">
      <p className="big">{STOPPED[problem].title}</p>
      <p className="sub">{STOPPED[problem].text}</p>
      {problem === 'save'
        ? <button type="button" className="btn primary" onClick={onRetry}>Try again</button>
        : <button type="button" className="btn primary" onClick={onExit}>Back to Today</button>}
    </div>
  )
}

/* ---------- Meet ---------- */

function MeetStep({ word, onNext }: { word: Word; onNext: (own: string) => void }) {
  const [revealed, setRevealed] = useState(false)
  const [own, setOwn] = useState(word.mySentence)
  useEffect(() => { void playWord(word) }, [word])
  const meanings = meaningsOf(word)
  const posList = Array.from(new Set(meanings.map(m => m.pos).filter(Boolean))).join(', ')
  const rewritten = meanings.filter(m => m.originalDefinition && m.originalDefinition !== m.definition)
  const credit = rewritten.length === 1 && meanings.length === 1
    ? `Rewritten from: “${rewritten[0].originalDefinition}” (Wiktionary, CC BY-SA)`
    : meanings.some(m => m.originalDefinition) ? `${meanings.length > 1 ? 'Meanings' : 'Meaning'} from Wiktionary (CC BY-SA)` : ''
  return (
    <section className="scr" aria-label={`Meet ${word.word}`}>
      <p className="label"><span className="chip green">{word.formOf ? 'New irregular form' : 'New word'}</span>Added by {word.addedBy}</p>
      <div className="word-line">
        <span className="word-xl"><PhraseText word={word} /></span>
        <button type="button" className="icon-btn big" onClick={() => void playWord(word)} aria-label={`Play ${word.word}`}><Icon name="speaker" /></button>
      </div>
      <p className="ipa"><Syllables word={word} />{word.ipa && <span>{word.ipa}</span>}{posList && <span className="pos">{posList}</span>}</p>
      {word.formOf && <FormLinkLine link={word.formOf} />}
      {word.metIn && <p className="sub">Met in: {word.metIn}</p>}
      {word.watchOut && <p className="watch"><b>Watch out:</b> {word.watchOut}</p>}
      {!revealed ? (
        <div className="card guess">
          <p><b>What might it mean?</b> {word.formOf ? `Think of what “${word.formOf.base}” means.` : meanings.length > 1 ? `It has ${meanings.length} meanings. Guess one first, even a wild guess.` : 'Have a guess first, even a wild one.'}</p>
          <button type="button" className="btn" onClick={() => setRevealed(true)}>{meanings.length > 1 ? 'Show the meanings' : 'Show the meaning'}</button>
        </div>
      ) : (
        <>
          <div className="card">
            <MeaningList word={word} big speakExample={s => void speak(s)} showLink={false} />
            {word.formOf && <p className="sub">“{word.word}” means the same as “{word.formOf.base}”: it is the {linkText(word.formOf)}. Say them together: {word.formOf.base}, {word.word}.</p>}
            {credit && <p className="credit">{credit}</p>}
            {word.examples.length > 0 && (
              <ul className="examples">
                {word.examples.slice(0, 3).map((ex, i) => (
                  <li key={i}><button type="button" className="icon-btn" onClick={() => void speak(ex)} aria-label="Play this sentence"><Icon name="speaker" className="sm" /></button><span>{ex}</span></li>
                ))}
              </ul>
            )}
            {word.hook && <p className="sub"><b>Memory hook:</b> {word.hook}</p>}
            {word.sentenceCredit && <p className="credit">{word.sentenceCredit}</p>}
          </div>
          <div className="card say">
            <p><b>Say it out loud twice.</b> Saying a new word helps it stick.</p>
            <div className="row"><button type="button" className="btn" onClick={() => void playWord(word)}>Hear it again</button><button type="button" className="btn" onClick={() => void playWord(word, true)}>Slowly</button></div>
          </div>
        </>
      )}
      <div className="field">
        <label htmlFor="meet-own">Your own sentence (optional)</label>
        <input id="meet-own" className="input" {...NO_TYPING_HELP} value={own} onChange={e => setOwn(e.target.value)} placeholder={`Use “${word.word}” in a sentence about you`} />
      </div>
      <div className="row-end">
        <button type="button" className="btn primary lg" disabled={!revealed} onClick={() => onNext(own)}>Next<Icon name="arrow" /></button>
      </div>
    </section>
  )
}

/* ---------- feedback ---------- */

function Feedback({ grade, title, outcome, onNext, children }: { grade: Grade; title: string; outcome: Outcome | null; onNext: () => void; children?: ReactNode }) {
  const tone = grade >= 3 ? 'good' : grade === 2 ? 'hard' : 'again'
  const now = new Date()
  let when = ''
  if (outcome) {
    if (outcome.graded) when = outcome.retryQueued ? `It comes back in a few minutes for another try, then ${backText(outcome.updated.dueAt, now)}.` : `Next review ${backText(outcome.updated.dueAt, now)}.`
    else when = outcome.retryQueued ? 'One more try in a few minutes.' : outcome.correct ? 'Practice try done. The schedule stays as it was.' : 'Enough tries for today. It comes back tomorrow.'
  }
  return (
    <div className={`fb fb-${tone}`} aria-live="polite">
      <p className="t">{title}</p>
      {children}
      {when && <p>{when}</p>}
      {outcome?.graded && <p className="small muted">Grade: {GRADE_LABEL[grade]}</p>}
      <div className="row-end"><button type="button" className="btn primary" autoFocus disabled={!outcome} onClick={onNext}>Next<Icon name="arrow" /></button></div>
    </div>
  )
}

function Letters({ target, check }: { target: string; check: TypedCheck }) {
  return (
    <p className="ans">
      {Array.from(target).map((ch, i) => (check.ok[i] ? <span key={i}>{ch}</span> : <mark key={i} className="miss">{ch}</mark>))}
    </p>
  )
}

/* ---------- typed (Hear it, Recall it) ---------- */

/** turn: which meaning and sentence this review takes (the card's review count, so each review moves on). */
interface StepProps { word: Word; card: CardRec; turn: number; onAnswer: OnAnswer; onNext: () => void; label: ReactNode; meaning?: number }

function TypedStep({ word, card: live, turn, onAnswer, onNext, label, direction, settings, meaning: retryMeaning }: StepProps & { direction: Direction; settings: Settings }) {
  const [card] = useState(live)
  const target = word.word
  const young = card.strengthDays < 7
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(direction === 'recall' && young ? 1 : 0)
  const [hints, setHints] = useState(0)
  const [check, setCheck] = useState<TypedCheck | null>(null)
  const [grade, setGrade] = useState<Grade>(1)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const t0 = useRef(performance.now())
  const input = useRef<HTMLInputElement>(null)
  const [mi] = useState(() => retryMeaning ?? meaningIndexFor(word, turn))
  const meaning = meaningsOf(word)[mi]
  const sentence = useMemo(() => {
    const all = sentencesFor(word, mi)
    return all.length ? all[turn % all.length] : ''
  }, [word, mi, turn])

  useEffect(() => {
    if (direction === 'hear') void playWord(word)
    input.current?.focus()
  }, [direction, word])

  const submit = async (raw: string) => {
    if (check) return
    const c = checkTyped(target, raw, settings.acceptBritish ? word.altSpellings : [])
    const ms = performance.now() - t0.current
    const g = rateTyped(c, { hints, ms, target, strengthDays: card.strengthDays })
    const slip = !c.correct && !c.empty ? classifySlip(target, raw) ?? undefined : undefined
    setCheck(c)
    setGrade(g)
    setOutcome(await onAnswer({ grade: g, correct: c.correct, answer: raw.trim(), ms, hints, format: 'typed', slip, meaning: mi }))
    void playWord(word)
  }

  const hint = () => {
    setShown(s => {
      let n = Math.max(s, 0) + 1
      while (target[n - 1] === ' ') n++ // phrases: a space is not a letter to reveal
      return Math.min(target.length - 1, n)
    })
    setHints(h => h + 1)
    input.current?.focus()
  }

  const showSlots = young || shown > 0
  const title = !check ? '' : check.correct ? (hints ? 'Correct, with a hint' : 'Correct') : check.nearMiss ? 'Almost' : check.empty ? 'Here is the word' : 'Not this time'

  return (
    <section className="scr" aria-label={DIRECTION_LABEL[direction]}>
      {label}
      {direction === 'hear' ? (
        <div className="hear-box">
          <button type="button" className="play" onClick={() => void playWord(word)} aria-label="Play the word"><Icon name="play" className="lg" /></button>
          <div className="row">
            <button type="button" className="btn" onClick={() => void playWord(word, true)}>Slowly</button>
            {word.examples[0] && <button type="button" className="btn" onClick={() => void speak(word.examples[0])}>Play a sentence</button>}
          </div>
        </div>
      ) : (
        <div className="card">
          {word.formOf ? (
            <>
              <p className="sub">Which word is the</p>
              <p className="def">{linkText(word.formOf)}?</p>
              <p className="small muted">{word.formOf.base}: {hideWord(meaning.definition, wordsToHide(word))}</p>
              <p className="cloze">{sentence && clozeOf(sentence, word.word) ? clozeOf(sentence, word.word) : formFrame(word.formOf)}</p>
            </>
          ) : (
            <>
              <p className="sub">Which word means</p>
              <p className="def">{hideWord(meaning.definition, wordsToHide(word))}</p>
              {sentence && <p className="cloze">{clozeOf(sentence, word.word)}</p>}
            </>
          )}
          <p className="pos">{meaning.pos}{young ? ` · ${target.length} letters` : ''}</p>
        </div>
      )}
      {showSlots && (
        <div className="slots" aria-label={`${target.length} letters`}>
          {Array.from(target).map((ch, i) => (ch === ' ' ? <span key={i} className="slot space" /> : <span key={i} className={`slot${i < shown || check ? ' shown' : ''}`}>{i < shown || check ? ch : ''}</span>))}
        </div>
      )}
      <form className="answer-form" onSubmit={e => { e.preventDefault(); void submit(value) }}>
        <label htmlFor="answer" className={direction === 'hear' ? 'h2' : 'sr'}>{direction === 'hear' ? 'Type the word you hear' : 'Your answer'}</label>
        <div className="answer-row">
          <input
            id="answer" ref={input} className="answer" value={value} onChange={e => setValue(e.target.value)} readOnly={!!check}
            {...NO_TYPING_HELP} enterKeyHint="done" inputMode="text" placeholder="type here"
          />
          <button type="submit" className="btn primary lg" disabled={!!check || !value.trim()}>Check</button>
        </div>
        {!check && (
          <div className="row">
            <button type="button" className="btn quiet" onClick={hint} disabled={shown >= target.length - 1}>{direction === 'hear' && shown === 0 ? 'Show first letter' : 'Next letter (hint)'}</button>
            <button type="button" className="btn quiet" onClick={() => void submit('')}>I don't know</button>
          </div>
        )}
      </form>
      {check && (
        <Feedback grade={grade} title={title} outcome={outcome} onNext={onNext}>
          <Letters target={target} check={check} />
          {!check.correct && value.trim() && <p className="small">You typed <span className="typed">{value.trim()}</span></p>}
          {check.variant && <p>British spelling <b>{check.variant}</b> accepted. In American English it is spelled <b>{target}</b>.</p>}
          {(direction === 'hear' || meaningsOf(word).length > 1) && <MeaningList word={word} />}
          <p className="small"><Syllables word={word} /> · say it out loud once.</p>
        </Feedback>
      )}
    </section>
  )
}

/* ---------- Use it: make a sentence ---------- */

const VERDICT_TITLE: Record<SentenceVerdict['verdict'], string> = { correct: 'Great sentence!', almost: 'Almost!', wrong: 'Not quite' }
const MEANING_CHECK: Record<SentenceChecks['meaning'], string> = { this: 'Right meaning', other: 'Another meaning of the word', unclear: 'Meaning not clear yet' }

/** What the checker looked at, so Chris (and the parent) can see which part to fix. */
function SentenceCheckList({ checks }: { checks: SentenceChecks }) {
  const rows = [
    { ok: checks.meaning === 'this', text: MEANING_CHECK[checks.meaning] },
    { ok: checks.sense, text: checks.sense ? 'Makes sense' : "Doesn't make sense yet" },
    { ok: checks.grammar, text: checks.grammar ? 'Good grammar' : 'Grammar to fix' },
  ]
  return (
    <ul className="verdict-checks">
      {rows.map(r => <li key={r.text} className={r.ok ? 'ok' : 'no'}><Icon name={r.ok ? 'check' : 'x'} className="sm" />{r.text}</li>)}
    </ul>
  )
}

function SentenceStep({ word, turn, onAnswer, onNext, onWait, onKeep, label, model, meaning: retryMeaning }: StepProps & { model: string; onWait: () => void; onKeep: (text: string) => void }) {
  const [mi] = useState(() => retryMeaning ?? meaningIndexFor(word, turn))
  const meaning = meaningsOf(word)[mi]
  const [text, setText] = useState('')
  const [problems, setProblems] = useState<SentenceProblem[]>([])
  const [busy, setBusy] = useState(false)
  // A word too long for the checker gets no Use-it card; one edited to be too long waits instead of sending a refused check.
  const [failed, setFailed] = useState(() => !fitsChecker(word))
  const [result, setResult] = useState<SentenceVerdict | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // Stuck: one example sentence with this meaning. A right sentence after it counts as Hard.
  const [example] = useState(() => [...sentencesFor(word, mi), ...allSentences(word)][0] ?? '')
  const [hints, setHints] = useState(0)
  const t0 = useRef(performance.now())
  const grade = result ? gradeForVerdict(result.verdict, hints) : null

  const submit = async () => {
    if (busy || result) return
    // Instant checks first: they ask Chris to try again without using up the question.
    const c = checkOwnSentence(text, word.word, allSentences(word))
    setProblems(c.problems)
    if (!c.ok) return
    setBusy(true)
    const v = await requestSentenceCheck({ ...checkInputFor(word, mi, text), model })
    setBusy(false)
    if (!v) return setFailed(true)
    setResult(v)
    const g = gradeForVerdict(v.verdict, hints)
    setOutcome(await onAnswer({ grade: g.grade, correct: g.correct, answer: text.trim(), ms: performance.now() - t0.current, hints, format: 'sentence', meaning: mi }))
    if (v.verdict === 'correct') onKeep(text.trim())
  }

  return (
    <section className="scr" aria-label="Use it: make a sentence">
      {label}
      <div className="card">
        <p className="sub">Make a sentence with</p>
        <p className="word-xl"><PhraseText word={word} /></p>
        {word.formOf && <FormLinkLine link={word.formOf} />}
        {/* The checker judges the sentence against this meaning (other meanings are "another meaning"), so say so. */}
        <p className="small muted">Use it with this meaning{meaning.pos ? ` (${meaning.pos})` : ''}: {meaning.definition}</p>
        {hints > 0 && example && <p className="better"><button type="button" className="icon-btn" onClick={() => void speak(example)} aria-label="Play this sentence"><Icon name="speaker" className="sm" /></button>For example: {example} Now make up your own.</p>}
      </div>
      <form className="answer-form" onSubmit={e => { e.preventDefault(); void submit() }}>
        <label htmlFor="own-sentence" className="sr">Your sentence</label>
        <textarea
          id="own-sentence" className="input own-sentence" rows={3} value={text} onChange={e => { setText(e.target.value); setProblems([]) }}
          readOnly={!!result || busy} autoFocus {...NO_TYPING_HELP} placeholder="Write your own sentence" maxLength={CHECK_LIMITS.sentence}
        />
        {problems.length > 0 && <ul className="problems" role="alert">{problems.map(p => <li key={p}>{PROBLEM_TEXT[p]}</li>)}</ul>}
        {!result && !failed && (
          <div className="row">
            <button type="submit" className="btn primary lg" disabled={busy || !text.trim()}>{busy ? 'Checking…' : 'Check my sentence'}</button>
            {example && hints === 0 && <button type="button" className="btn quiet" disabled={busy} onClick={() => setHints(1)}>Show me an example</button>}
          </div>
        )}
      </form>
      {failed && (
        <div className="notice">
          <p>The sentence checker can't answer right now, so this card waits for another day.</p>
          <div className="row-end"><button type="button" className="btn primary" autoFocus onClick={onWait}>Next<Icon name="arrow" /></button></div>
        </div>
      )}
      {result && grade && (
        <Feedback grade={grade.grade} title={VERDICT_TITLE[result.verdict]} outcome={outcome} onNext={onNext}>
          {result.checks && <SentenceCheckList checks={result.checks} />}
          {result.tip && <p>{result.tip}</p>}
          {result.better && normalize(result.better) !== normalize(text) && (
            <p className="better">
              <button type="button" className="icon-btn" onClick={() => void speak(result.better)} aria-label="Play this sentence"><Icon name="speaker" className="sm" /></button>
              {result.better}
            </p>
          )}
          <MeaningList word={word} />
        </Feedback>
      )}
    </section>
  )
}

/* ---------- fill the gap (phrases: look ___ the picture) ---------- */

function GapStep({ word, card: live, turn, onAnswer, onNext, label, meaning: retryMeaning }: StepProps) {
  const [card] = useState(live)
  const [mi] = useState(() => retryMeaning ?? meaningIndexFor(word, turn))
  const key = word.keyWord ?? defaultKey(word.word)
  // Take turns between the sentences, so Chris learns the combination rather than one sentence.
  const [gap] = useState(() => gapText(word.word, key, rotate([...new Set([...sentencesFor(word, mi), ...allSentences(word)])], turn)))
  // Choices while the phrase is young (and the key word has a set of look-alikes); typing once it is known.
  const [choices] = useState(() => (card.strengthDays < 7 ? gapChoices(gap.answer) : null))
  const [value, setValue] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [check, setCheck] = useState<TypedCheck | null>(null)
  const [grade, setGrade] = useState<Grade>(1)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [hints, setHints] = useState(0)
  const t0 = useRef(performance.now())
  const input = useRef<HTMLInputElement>(null)
  const meaning = meaningsOf(word)[mi]
  const done = picked !== null || check !== null
  const correct = picked !== null ? picked === gap.answer.toLowerCase() : !!check?.correct

  useEffect(() => { input.current?.focus() }, [])

  const finish = async (g: Grade, ok: boolean, answer: string, format: AnswerFormat) => {
    setGrade(g)
    setOutcome(await onAnswer({ grade: g, correct: ok, answer, ms: performance.now() - t0.current, hints, format, meaning: mi }))
    void speak(word.word)
  }
  const pick = (c: string) => {
    if (done) return
    setPicked(c)
    const ok = c === gap.answer.toLowerCase()
    void finish(rateChoice(ok, performance.now() - t0.current), ok, c, 'cloze')
  }
  const submit = (raw: string) => {
    if (done) return
    const c = checkTyped(gap.answer, raw)
    setCheck(c)
    void finish(rateTyped(c, { hints, ms: performance.now() - t0.current, target: gap.answer, strengthDays: card.strengthDays }), c.correct, raw.trim(), 'typed')
  }

  return (
    <section className="scr" aria-label="Fill the gap">
      {label}
      <div className="card">
        <p className="sub">Which word is missing?</p>
        <p className="gap-text">{gap.text}</p>
        <p className="small muted">It means: {hideWord(meaning.definition, wordsToHide(word))}</p>
      </div>
      {choices ? (
        <div className="opts">
          {choices.map((c, i) => (
            <button key={c} type="button" className={`opt${done && c === gap.answer.toLowerCase() ? ' ok' : ''}${picked === c && c !== gap.answer.toLowerCase() ? ' no' : ''}`} disabled={done} onClick={() => pick(c)}>
              <span className="n">{i + 1}</span>{c}
            </button>
          ))}
        </div>
      ) : (
        <form className="answer-form" onSubmit={e => { e.preventDefault(); submit(value) }}>
          <label htmlFor="answer" className="sr">The missing word</label>
          <div className="answer-row">
            <input
              id="answer" ref={input} className="answer" value={value} onChange={e => setValue(e.target.value)} readOnly={done}
              {...NO_TYPING_HELP} enterKeyHint="done" placeholder="missing word"
            />
            <button type="submit" className="btn primary lg" disabled={done || !value.trim()}>Check</button>
          </div>
          {!done && (
            <div className="row">
              <button type="button" className="btn quiet" onClick={() => { setHints(h => h + 1); setValue(gap.answer.slice(0, Math.min(gap.answer.length - 1, hints + 1))); input.current?.focus() }} disabled={hints >= gap.answer.length - 1}>Next letter (hint)</button>
              <button type="button" className="btn quiet" onClick={() => submit('')}>I don't know</button>
            </div>
          )}
        </form>
      )}
      {done && (
        <Feedback grade={grade} title={correct ? (hints ? 'Correct, with a hint' : 'Correct') : check?.nearMiss ? 'Almost' : 'Not this time'} outcome={outcome} onNext={onNext}>
          <p className="word-md"><PhraseText word={word} /></p>
          {check && !check.correct && value.trim() && <p className="small">You typed <span className="typed">{value.trim()}</span></p>}
          <MeaningList word={word} />
          <p className="small">Say the whole phrase out loud once.</p>
        </Feedback>
      )}
    </section>
  )
}

/* ---------- choices (See it, cloze, look-alike spellings) ---------- */

function ChoiceStep({ word, card: live, turn, onAnswer, onNext, label, format, all: allLive, meaning: retryMeaning }: StepProps & { format: 'meaning-choice' | 'link-choice' | 'cloze-choice' | 'spelling-choice'; all: Word[] }) {
  const [card] = useState(live)
  const [all] = useState(allLive)
  const [mi] = useState(() => retryMeaning ?? meaningIndexFor(word, turn))
  const [picked, setPicked] = useState<number | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [grade, setGrade] = useState<Grade>(1)
  const t0 = useRef(performance.now())

  const { prompt, options } = useMemo((): { prompt: ReactNode; options: { label: string; correct: boolean; full?: string }[] } => {
    if (format === 'spelling-choice') {
      const opts = shuffle([{ label: word.word, correct: true }, ...lookAlikes(word.word, all.map(w => w.word)).map(l => ({ label: l, correct: false }))])
      return { prompt: <p className="h2">Which spelling is the word you hear?</p>, options: opts }
    }
    if (format === 'link-choice' && word.formOf) {
      const opts = linkChoices(word.word, word.formOf).map(o => ({ label: capital(o.label), correct: o.correct }))
      return { prompt: <><p className="word-xl center">{word.word}</p><p className="h2">What is it?</p></>, options: opts }
    }
    if (format === 'cloze-choice') {
      const s = allSentences(word)
      const opts = shuffle([{ label: word.word, correct: true }, ...distractors(word, all, 'word').map(w => ({ label: w.word, correct: false }))])
      return { prompt: <><p className="h2">Which word fits?</p><p className="cloze">{clozeOf(s[card.reps % s.length], word.word)}</p></>, options: opts }
    }
    const m = meaningsOf(word)[mi]
    // Each definition without its own word, or the right one would be the only one naming the word shown.
    const opts = shuffle(meaningOptions({ ...word, definition: m.definition }, distractors(word, all, 'definition', m.pos, Infinity)))
    return { prompt: <><p className="word-xl center"><PhraseText word={word} /></p><p className="h2">What does it mean?</p></>, options: opts }
  }, [word, all, format, card.reps, mi])

  useEffect(() => {
    if (format === 'spelling-choice') void playWord(word)
  }, [format, word])

  // The right meaning in full for the feedback (the option itself may have the word blanked).
  const right = options.find(o => o.correct)
  const rightLabel = right?.full ?? right?.label ?? ''

  const pick = async (i: number) => {
    if (picked !== null) return
    const ms = performance.now() - t0.current
    const correct = options[i].correct
    const g = rateChoice(correct, ms)
    setPicked(i)
    setGrade(g)
    setOutcome(await onAnswer({ grade: g, correct, answer: options[i].full ?? options[i].label, ms, hints: 0, format: format === 'cloze-choice' ? 'cloze' : 'choice', meaning: mi }))
    void playWord(word)
  }

  useEffect(() => {
    if (picked !== null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || (e.target as Element).closest?.('dialog') || e.metaKey || e.ctrlKey || e.altKey) return
      const n = Number(e.key)
      if (n >= 1 && n <= options.length) void pick(n - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <section className="scr" aria-label={DIRECTION_LABEL[card.direction]}>
      {label}
      {format === 'spelling-choice' && (
        <div className="hear-box"><button type="button" className="play" onClick={() => void playWord(word)} aria-label="Play the word"><Icon name="play" className="lg" /></button></div>
      )}
      {prompt}
      <div className="opts">
        {options.map((o, i) => (
          <button key={i} type="button" className={`opt${picked !== null && o.correct ? ' ok' : ''}${picked === i && !o.correct ? ' no' : ''}`} disabled={picked !== null} onClick={() => void pick(i)}>
            <span className="n">{i + 1}</span>{o.label}
          </button>
        ))}
      </div>
      {picked !== null && (
        <Feedback grade={grade} title={options[picked].correct ? 'Correct' : 'Not this time'} outcome={outcome} onNext={onNext}>
          {format !== 'meaning-choice' && <MeaningList word={word} />}
          {format === 'meaning-choice' && !options[picked].correct && <p><b>{word.word}</b>: {withStop(rightLabel)}</p>}
          {format === 'meaning-choice' && meaningsOf(word).length > 1 && <><p className="small">All its meanings:</p><MeaningList word={word} /></>}
          <p className="small"><Syllables word={word} /> · say it out loud once.</p>
        </Feedback>
      )}
    </section>
  )
}

/* ---------- flip (stable See it cards) ---------- */

function FlipStep({ word, card: live, onAnswer, onNext, label }: StepProps) {
  const [card] = useState(live)
  const [shown, setShown] = useState(false)
  const [grade, setGrade] = useState<Grade | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const t0 = useRef(performance.now())
  const pool = [...meaningsOf(word).map(m => m.example ?? ''), ...word.examples].filter(Boolean)
  const example = pool.length ? pool[card.reps % pool.length] : ''

  const rate = async (g: Grade) => {
    if (grade) return
    setGrade(g)
    setOutcome(await onAnswer({ grade: g, correct: g > 1, answer: '', ms: performance.now() - t0.current, hints: 0, format: 'flip' }))
  }

  return (
    <section className="scr" aria-label="See it">
      {label}
      <p className="word-xl center"><PhraseText word={word} /></p>
      {!shown ? (
        <div className="card guess">
          <p><b>What does it mean?</b> Say the meaning to yourself, then check.</p>
          <button type="button" className="btn primary" autoFocus onClick={() => { setShown(true); void playWord(word) }}>Show the meaning</button>
        </div>
      ) : (
        <>
          <div className="card">
            <MeaningList word={word} big />
            {example && <p className="sub">{example}</p>}
          </div>
          {!grade ? (
            <div className="grid" style={{ display: 'grid', gap: 8 }}>
              <p className="sub">How well did you know it?</p>
              <div className="grades">
                <button type="button" className="btn" onClick={() => void rate(1)}>Forgot</button>
                <button type="button" className="btn" onClick={() => void rate(2)}>Hard</button>
                <button type="button" className="btn primary" onClick={() => void rate(3)}>Got it</button>
                <button type="button" className="btn" onClick={() => void rate(4)}>Easy</button>
              </div>
            </div>
          ) : (
            <Feedback grade={grade} title={grade > 1 ? 'Nice' : 'It will come back soon'} outcome={outcome} onNext={onNext} />
          )}
        </>
      )}
    </section>
  )
}

/* ---------- summary ---------- */

function Summary({ done, minutes, words, sentencesWaiting, onExit, onGarden, onAnother }: { done: Finished; minutes: number; words: Map<string, Word>; sentencesWaiting: number; onExit: () => void; onGarden: () => void; onAnother: () => void }) {
  const graded = done.items.filter(l => l.kind !== 'meet')
  const right = graded.filter(l => l.correct).length
  const met = done.items.filter(l => l.kind === 'meet')
  const now = new Date()
  const days = useStreak(now)?.days ?? 0
  return (
    <section className="scr" aria-label="Pomodoro finished">
      <p className="label">Pomodoro finished</p>
      <h1 className="h1">{right === graded.length && graded.length > 0 ? 'Every answer right!' : 'Nice work'}</h1>
      <p className="notice green saved" role="status"><span><Icon name="check" className="sm" /> <b>Saved:</b> {workText(tally(done.pomodoro.ops))}.</span></p>
      <div className="stats3">
        <div className="stat"><b>{graded.length}</b><span>cards answered</span></div>
        <div className="stat"><b>{right} of {graded.length}</b><span>right first time</span></div>
        <div className="stat"><b>{days}</b><span>{days === 1 ? 'day' : 'days'} in a row</span></div>
      </div>
      {done.goal && <p className="sub">{goalAfterText(done.goal, minutes)}</p>}
      {sentencesWaiting > 0 && <p className="notice">The sentence checker couldn't answer, so {sentencesWaiting} Use-it {sentencesWaiting === 1 ? 'card waits' : 'cards wait'} for another day.</p>}
      <div className="card">
        <p className="label">When each word comes back</p>
        <ul className="done-list">
          {met.map((l, i) => (
            <li key={`m${i}`}><span className="w">{words.get(l.wordId)?.word}</span><span className="m">Met today · other directions start tomorrow</span><span className="rating r4">New</span></li>
          ))}
          {graded.map((l, i) => (
            <li key={i}>
              <span className="w">{words.get(l.wordId)?.word}</span>
              <span className="m">{DIRECTION_LABEL[l.kind as Direction]} · back {l.dueAt ? backText(l.dueAt, now) : 'later'}</span>
              <span className={`rating r${l.grade}`}>{GRADE_LABEL[l.grade!]}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="row-end">
        <button type="button" className="btn quiet" onClick={onGarden}>See the garden</button>
        {done.goal && goalLeft(done.goal) > 0 ? (
          <>
            <button type="button" className="btn" onClick={onExit}>Take a break</button>
            <button type="button" className="btn primary" onClick={onAnother}>Start another<Icon name="arrow" /></button>
          </>
        ) : (
          <button type="button" className="btn primary" onClick={onExit}>Back to Today</button>
        )}
      </div>
    </section>
  )
}
