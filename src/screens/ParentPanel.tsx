import { useState, type FormEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { NotionError } from '../lib/notion'
import { notionStore } from '../lib/notionSync'
import { getLock, passwordProblem, removePassword, setPassword } from '../lib/parentLock'
import { DigitsField } from '../parentLock'
import { useSync } from '../sync'
import { ConfirmButton, useToast } from '../ui'

/** Settings section: set, change or remove the parent password. keepOpen: Settings stay open after setting it. */
export function ParentPanel({ learner, keepOpen }: { learner: string; keepOpen: () => void }) {
  const { link, client, canSync } = useSync()
  const toast = useToast()
  const lock = useLiveQuery(getLock, [])
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)

  /** Writes to Notion and says how it went. */
  const change = async (run: () => Promise<void>, done: string) => {
    setBusy(true)
    try {
      await run()
      setEditing(false)
      toast(done)
    } catch (e) {
      const offline = e instanceof NotionError && e.code === 'offline'
      console[offline ? 'warn' : 'error']('parent password: could not be changed', e)
      toast(`The parent password was not changed. ${offline ? 'There is no connection to Notion; please try again later.' : e instanceof Error ? e.message : ''}`)
    } finally {
      setBusy(false)
    }
  }
  const set = (digits: string) => {
    keepOpen()
    return change(() => setPassword(notionStore(client, link!), digits), 'The parent password is set. Other devices with this garden ask for it after their next sync.')
  }
  const remove = () => change(() => removePassword(notionStore(client, link!)), 'The parent password is removed.')

  return (
    <>
      <h2 className="h2">Parent password</h2>
      <div className="card">
        <p className="sub">{lock ? 'A parent password is set.' : 'No parent password is set.'} With one, {learner} can't open Settings, or pause or remove a word, without it.</p>
        {!canSync ? (
          <p className="help">{link ? 'Changing it needs a connection to this garden’s Notion account.' : 'To set one, connect a Notion account and choose a database first. The password is kept there, so it works on every device, and deleting its row in Notion resets it when it is forgotten.'}</p>
        ) : editing ? (
          <NewPassword busy={busy} onSave={d => void set(d)} onCancel={() => setEditing(false)} />
        ) : (
          <div className="row">
            <button type="button" className="btn" disabled={busy || lock === undefined} onClick={() => setEditing(true)}>{lock ? 'Change password' : 'Set a password'}</button>
            {lock && (busy ? <span className="sub">Working…</span> : <ConfirmButton label="Remove password" confirmLabel="Remove it" onConfirm={() => void remove()} />)}
          </div>
        )}
        {canSync && <p className="help">Notion gets a row called “Parent password”, without the digits. Anyone who can open the database can delete that row, so check that {learner}'s device is not signed in to Notion itself.</p>}
      </div>
    </>
  )
}

function NewPassword({ busy, onSave, onCancel }: { busy: boolean; onSave: (digits: string) => void; onCancel: () => void }) {
  const [digits, setDigits] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const p = passwordProblem(digits) ?? (digits === again ? null : 'The two entries are not the same.')
    setProblem(p)
    if (!p) onSave(digits)
  }
  return (
    <form className="lock-form" onSubmit={submit}>
      <DigitsField id="new-password" label="New password (4 to 8 digits)" value={digits} onChange={setDigits} disabled={busy} autoFocus />
      <DigitsField id="new-password-again" label="The same digits again" value={again} onChange={setAgain} disabled={busy} />
      <p className="help" role="alert">{problem}</p>
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving to Notion…' : 'Save password'}</button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}
