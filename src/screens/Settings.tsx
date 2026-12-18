import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { eraseEverything, exportData, getRestarts, importData, saveDirections, saveSettings } from '../lib/db'
import { restartText } from '../lib/restart'
import { setVoiceLang, speak, speechStatusText } from '../lib/audio'
import { DIRECTION_LABEL, DIRECTIONS, POMODORO_MINUTES, PRACTICE_RANGE, type Settings } from '../lib/types'
import { checkerStatusText, sentenceCheckStatus, switchState, type CheckerStatus } from '../lib/sentenceCheck'
import { pickModel } from '../lib/shared'
import { dayKey } from '../lib/util'
import { ConfirmButton, useSpeechStatus, useToast } from '../ui'
import { useSync } from '../sync'
import { ParentOnly } from '../parentLock'
import { NotionPanel } from './NotionPanel'
import { ParentPanel } from './ParentPanel'

/** Settings, behind the parent password when one is set. */
export function SettingsScreen({ settings }: { settings: Settings }) {
  return <ParentOnly title="Settings">{keepOpen => <SettingsForm settings={settings} keepOpen={keepOpen} />}</ParentOnly>
}

function SettingsForm({ settings, keepOpen }: { settings: Settings; keepOpen: () => void }) {
  const toast = useToast()
  const { link, server } = useSync()
  const file = useRef<HTMLInputElement>(null)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [learner, setLearner] = useState(settings.learner)
  const [addedBy, setAddedBy] = useState(settings.addedBy)
  const restarts = restartText(useLiveQuery(getRestarts, []) ?? [], new Date())

  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted).catch(() => setPersisted(null))
  }, [])

  // Whether the AI sentence checker is set up for this device's Notion account; asked again after connecting.
  // Not while the sign-in state is still loading, so the answer is not about to change.
  const [checker, setChecker] = useState<CheckerStatus | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    setChecker(undefined)
    if (server.kind !== 'loading') void sentenceCheckStatus(undefined, 10_000).then(s => { if (live) setChecker(s) })
    return () => { live = false }
  }, [server.kind])
  const useSwitch = switchState(checker, settings.directions.use)
  const voice = useSpeechStatus(server.kind)

  const save = (patch: Partial<Settings>) => void saveSettings(patch)

  const doExport = async () => {
    const blob = new Blob([await exportData()], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `word-garden-backup-${dayKey(new Date())}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    toast('Backup saved to your downloads.')
  }

  const doImport = async (f: File) => {
    try {
      const r = await importData(await f.text())
      toast(`Restored ${r.words} words and ${r.reviews} answers.`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That file could not be read.')
    }
  }

  return (
    <section className="scr" aria-label="Settings">
      <h1 className="h2">Settings</h1>

      <div className="card settings">
        <div className="set-row">
          <label htmlFor="set-learner">Learner's name</label>
          <input id="set-learner" className="input" value={learner} onChange={e => setLearner(e.target.value)} onBlur={() => learner.trim() && save({ learner: learner.trim() })} />
        </div>
        <div className="set-row">
          <label htmlFor="set-by">"Added by" name on this device</label>
          <input id="set-by" className="input" value={addedBy} onChange={e => setAddedBy(e.target.value)} onBlur={() => addedBy.trim() && save({ addedBy: addedBy.trim() })} />
        </div>
      </div>

      <h2 className="h2">Practice</h2>
      <div className="card settings">
        <div className="set-row">
          <label htmlFor="set-new">New words per day</label>
          <input type="range" id="set-new" {...PRACTICE_RANGE.newPerDay} value={settings.newPerDay} aria-valuetext={`${settings.newPerDay} words`} aria-describedby="set-new-help"
            onChange={e => save({ newPerDay: Number(e.target.value) })} />
          <output htmlFor="set-new" className="wide">{settings.newPerDay}</output>
          <span className="help" id="set-new-help">Part of each day's goal, with all the reviews due. Each new word takes about a minute.</span>
        </div>
        <div className="set-row">
          <label htmlFor="set-limit">Review limit</label>
          <input type="range" id="set-limit" {...PRACTICE_RANGE.reviewLimit} value={settings.reviewLimit} aria-valuetext={`${settings.reviewLimit} reviews`} aria-describedby="set-limit-help"
            onChange={e => save({ reviewLimit: Number(e.target.value) })} />
          <output htmlFor="set-limit" className="wide">{settings.reviewLimit}</output>
          <span className="help" id="set-limit-help">No new words on a day with more reviews than this. A higher limit brings more new words and longer days.</span>
        </div>
        <div className="set-row">
          <span className="lbl" id="len-label">Pomodoro length</span>
          <div className="tabs" role="group" aria-labelledby="len-label">
            {POMODORO_MINUTES.map(m => <button key={m} type="button" className={settings.sessionMinutes === m ? 'on' : ''} aria-pressed={settings.sessionMinutes === m} onClick={() => save({ sessionMinutes: m })}>{m} min</button>)}
          </div>
          <span className="help">{settings.learner} practices in blocks this long. Leaving one early loses its answers; it also ends early, and is saved, when no cards are left for today.</span>
        </div>
        <div className="set-row">
          <span className="lbl" id="ret-label">Target recall</span>
          <div className="tabs" role="group" aria-labelledby="ret-label">
            {[0.85, 0.9, 0.95].map(r => <button key={r} type="button" className={settings.targetRecall === r ? 'on' : ''} aria-pressed={settings.targetRecall === r} onClick={() => save({ targetRecall: r })}>{Math.round(r * 100)}%</button>)}
          </div>
          <span className="help">Higher means more reviews.</span>
        </div>
        <div className="set-row">
          <span className="lbl">Directions</span>
          <div className="checks">
            {DIRECTIONS.map(d => {
              // Use it needs the AI checker: it can always be turned off, and turned on only when the checker is ready.
              // aria-disabled, not disabled: it stays reachable by keyboard, so the reason below is read out.
              const locked = d === 'use' && !useSwitch.canChange
              return (
                <label key={d} htmlFor={`dir-${d}`}>
                  <input type="checkbox" id={`dir-${d}`} checked={settings.directions[d]} aria-disabled={locked || undefined} aria-describedby={d === 'use' ? 'set-use-help' : undefined}
                    onChange={e => {
                      if (locked) return toast(checkerStatusText(checker, server.kind, { learner: settings.learner, on: false }))
                      const next = { ...settings.directions, [d]: e.target.checked }
                      // A new word's first check is Hear, See or Recall, so one of them stays on.
                      if (!next.hear && !next.see && !next.recall) return toast('Keep at least one of Hear it, See it and Recall it on.')
                      void saveDirections(next)
                    }} />
                  {DIRECTION_LABEL[d]}{d === 'use' && ' (AI-checked sentence)'}
                </label>
              )
            })}
          </div>
          <span className="help" id="set-use-help">
            Use it: {settings.learner} writes a sentence with the word in the meaning shown, and the AI checks the grammar, the sense and the meaning.{' '}
            {checkerStatusText(checker, server.kind, { learner: settings.learner, on: settings.directions.use, model: settings.checkerModel })}
          </span>
        </div>
        {/* The models of the server's AI keys; shown once the checker is ready for this account. */}
        {checker?.models && (
          <div className="set-row">
            <label htmlFor="set-model">AI model for Use it</label>
            <select id="set-model" className="input model" value={pickModel(checker.models, settings.checkerModel)?.id} aria-describedby="set-model-help" onChange={e => save({ checkerModel: e.target.value })}>
              {checker.models.map(m => <option key={m.id} value={m.id}>{m.label}{m.note && ` (${m.note})`}</option>)}
            </select>
            <span className="help" id="set-model-help">If checks often fail, the model may be busy: choose another. Models differ in price and in how well they judge. Set on each device.</span>
          </div>
        )}
        {restarts && <p className="help">{restarts}</p>}
      </div>

      <h2 className="h2">Voice and spelling</h2>
      <div className="card settings">
        <div className="set-row">
          <label htmlFor="set-voice">Voice</label>
          {/* The sample plays in the new accent at once; the saved setting reaches the player a moment later. */}
          <select id="set-voice" className="input" value={settings.voice} aria-describedby="set-voice-help" onChange={e => { const v = e.target.value as Settings['voice']; save({ voice: v }); setVoiceLang(v); void speak(v === 'en-US' ? 'color' : 'colour') }}>
            <option value="en-US">American English</option>
            <option value="en-GB">British English</option>
          </select>
          <span className="help" id="set-voice-help">{speechStatusText(voice, server.kind)}</span>
        </div>
        <div className="set-row">
          <label htmlFor="set-british">Accept British spellings too (colour for color)</label>
          <input type="checkbox" id="set-british" checked={settings.acceptBritish} onChange={e => save({ acceptBritish: e.target.checked })} />
        </div>
      </div>

      <NotionPanel settings={settings} />

      <ParentPanel learner={settings.learner} keepOpen={keepOpen} />

      <h2 className="h2">Your data</h2>
      <div className="card">
        <p className="sub">{link ? 'Words and their schedules are on this device and in Notion. The answer history (for streaks and progress charts) stays on this device, so a backup still helps.' : 'Without Notion, everything is stored on this device only, so save a backup now and then.'}</p>
        {persisted === false && <p className="help">This browser may clear the data if the app goes unused for a while. On iPad, add Word Garden to the Home Screen to keep it.</p>}
        <div className="row">
          <button type="button" className="btn" onClick={() => void doExport()}>Save a backup</button>
          <button type="button" className="btn" onClick={() => file.current?.click()}>Restore from a backup</button>
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = '' }} />
        </div>
        <p className="help">Restoring replaces every word and answer on this device with the ones in the file.{link ? ' Erasing clears this device only; the Notion database keeps its copy.' : ''}</p>
        <div className="row"><ConfirmButton label="Erase everything" confirmLabel="Erase all words and history" onConfirm={() => void eraseEverything().then(() => toast('Everything was erased.'))} /></div>
      </div>
    </section>
  )
}
