/** The parent password on screen: the field, the question before an action, and the lock over Settings. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { SIGN_IN_URL } from './lib/notion'
import { checkPassword, getLock, MAX_DIGITS, tryWait, type Check } from './lib/parentLock'
import { useSync } from './sync'
import { Icon, Modal, NO_TYPING_HELP, useToast } from './ui'

/** A plain text field with hidden digits: as a password field, the iPad would offer to save and fill it in. */
export function DigitsField({ id, label, value, onChange, disabled, autoFocus }: { id: string; label: string; value: string; onChange: (digits: string) => void; disabled?: boolean; autoFocus?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input digits" inputMode="numeric" maxLength={MAX_DIGITS} {...NO_TYPING_HELP} disabled={disabled} autoFocus={autoFocus}
        value={value} onChange={e => onChange(e.target.value.replace(/[^0-9]/g, ''))} />
    </div>
  )
}

const refusalText = (c: Extract<Check, { ok: false }>) =>
  `That is not the password. ${c.waitMs ? 'That was the last try for now.' : `${c.triesLeft} ${c.triesLeft === 1 ? 'try' : 'tries'} left.`}`

/** Asks for the password and calls onRight once it is right. After too many wrong tries it counts down first. */
function PasswordForm({ onRight, onCancel }: { onRight: () => void; onCancel?: () => void }) {
  const [digits, setDigits] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [waitMs, setWaitMs] = useState(0)

  useEffect(() => void tryWait().then(setWaitMs), [])
  useEffect(() => {
    if (!waitMs) return
    const t = window.setTimeout(() => void tryWait().then(setWaitMs), Math.min(1000, waitMs))
    return () => window.clearTimeout(t)
  }, [waitMs])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || waitMs || !digits) return
    setBusy(true)
    try {
      const r = await checkPassword(digits)
      if (r.ok) return onRight()
      setDigits('')
      setProblem(refusalText(r))
      setWaitMs(r.waitMs)
    } catch (err) {
      console.error('parent password: could not be checked', err)
      setProblem('The password could not be checked on this device. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="lock-form" onSubmit={e => void submit(e)}>
      <DigitsField id="parent-password" label="Parent password" value={digits} onChange={d => { setDigits(d); setProblem(null) }} autoFocus />
      <p className="help" role="alert">{problem}</p>
      {waitMs > 0 && <p className="help">Too many wrong tries. Try again in {Math.ceil(waitMs / 1000)} seconds.</p>}
      <div className="row-end">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="btn primary" disabled={busy || waitMs > 0 || !digits}>{busy ? 'Checking…' : 'Unlock'}</button>
      </div>
    </form>
  )
}

/** One right entry lasts until this screen is left or the app goes to the background. */
function useUnlocked(): [boolean, (on: boolean) => void] {
  const [unlocked, setUnlocked] = useState(false)
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') setUnlocked(false) }
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [])
  // The check takes a moment: if the app went to the background meanwhile, it stays locked.
  return [unlocked, on => setUnlocked(on && document.visibilityState === 'visible')]
}

/**
 * For actions a parent has to allow: ask('remove “glimpse”', run) runs at once when no password is set or it
 * was just entered, and otherwise after the right password. Put `question` in the page.
 */
export function useParentOk(): { ask: (what: string, run: () => void) => void; question: ReactNode } {
  const [unlocked, setUnlocked] = useUnlocked()
  const [asked, setAsked] = useState<{ what: string; run: () => void } | null>(null)
  const toast = useToast()
  const ask = (what: string, run: () => void) => void getLock()
    .then(lock => (lock && !unlocked ? setAsked({ what, run }) : run()))
    .catch(e => {
      console.error('parent password: could not be read', e)
      toast('That did not work on this device. Please try again.')
    })
  const close = () => setAsked(null)
  const question = asked && (
    <Modal label="Parent password" onClose={close}>
      <p className="h2">Ask a parent</p>
      <p>The parent password is needed to {asked.what}.</p>
      <PasswordForm onCancel={close} onRight={() => { setUnlocked(true); close(); asked.run() }} />
    </Modal>
  )
  return { ask, question }
}

/** Shows its children only after the parent password, when one is set. keepOpen: for when it is set inside. */
export function ParentOnly({ title, children }: { title: string; children: (keepOpen: () => void) => ReactNode }) {
  const lock = useLiveQuery(getLock, [])
  const [unlocked, setUnlocked] = useUnlocked()
  if (lock === undefined) return null
  if (!lock || unlocked) return children(() => setUnlocked(true))
  return (
    <section className="scr" aria-label={`${title} are locked`}>
      <h1 className="h2">{title}</h1>
      <div className="card locked">
        <p className="big"><Icon name="lock" /> For parents</p>
        <p className="sub">Enter the parent password to see and change the settings.</p>
        <PasswordForm onRight={() => setUnlocked(true)} />
      </div>
      <Forgotten />
    </section>
  )
}

/** The way out of a forgotten password, which only someone who can open the Notion database has. */
function Forgotten() {
  const { canSync, server, syncNow, refreshServer, status } = useSync()
  return (
    <details className="card">
      <summary>Forgot the password?</summary>
      <p className="sub">Open the garden's database in Notion and delete the row “Parent password (delete this row to reset it)”. Then {canSync ? 'sync here' : 'connect this device to Notion'}, and the settings open without a password.</p>
      <div className="row">
        {canSync
          ? <button type="button" className="btn" disabled={status.state === 'running'} onClick={() => void syncNow()}><Icon name="sync" />{status.state === 'running' ? 'Syncing…' : 'Sync now'}</button>
          : server.kind === 'signed_in' || server.kind === 'signed_out'
            ? <a className="btn" href={SIGN_IN_URL}><Icon name="cloud" />Connect Notion</a>
            : <><span className="sub">Notion can't be reached right now. Check the internet connection.</span><button type="button" className="btn" onClick={() => void refreshServer()}>Try again</button></>}
      </div>
      <p className="help">If the whole database was deleted, restore it from Notion's trash first.</p>
    </details>
  )
}
