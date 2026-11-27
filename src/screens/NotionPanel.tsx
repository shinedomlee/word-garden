import { useEffect, useState } from 'react'
import { createDatabase, findDatabases, prepareDatabase, sharedPages, SIGN_IN_URL, trashDatabase, type Account, type DatabaseLink, type PageChoice } from '../lib/notion'
import { clearSyncRecords, setLink } from '../lib/notionSync'
import type { Settings } from '../lib/types'
import { useSync } from '../sync'
import { ConfirmButton, Icon, useToast } from '../ui'

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''

/** Settings section: the Notion account this device signs in with, and the database the words go to. */
export function NotionPanel({ settings }: { settings: Settings }) {
  const { server } = useSync()
  return (
    <>
      <h2 className="h2">Notion account</h2>
      <div className="card notion">
        {server.kind === 'loading' && <p className="sub">Checking Notion…</p>}
        {server.kind === 'unavailable' && (
          <>
            <p className="sub">Notion sync needs Word Garden's small server, which is not running here.</p>
            <p className="help">It runs when the app is published with <code>npm run deploy</code> (Cloudflare Pages), or locally with <code>npm run dev:api</code> next to <code>npm run dev</code>. The README has the steps.</p>
          </>
        )}
        {server.kind === 'not_configured' && (
          <>
            <p className="sub">The server is running, but it has no Notion keys yet.</p>
            <p className="help">Set NOTION_CLIENT_ID, NOTION_CLIENT_SECRET and SESSION_SECRET (see the README), then reload this page.</p>
          </>
        )}
        {server.kind === 'signed_out' && <SignedOut />}
        {server.kind === 'signed_in' && <SignedIn account={server.account} settings={settings} />}
      </div>
    </>
  )
}

function SignedOut() {
  return (
    <>
      <p className="sub">Connect a Notion account to keep every word, its meaning and how well it is known in a Notion database. Other devices that connect to the same database get the same garden.</p>
      <div className="row">
        <a className="btn primary" href={SIGN_IN_URL}><Icon name="cloud" />Connect Notion</a>
      </div>
      <p className="help">Notion asks which pages Word Garden may use. Pick one page, for example a page called “Chris's words”. The database is made inside it.</p>
    </>
  )
}

function AccountLine({ account }: { account: Account }) {
  const { signOut } = useSync()
  const toast = useToast()
  const icon = account.workspace.icon
  return (
    <div className="account">
      {account.user.avatar ? <img className="acct-pic" src={account.user.avatar} alt="" /> : <span className="acct-pic" aria-hidden="true">{icon && !icon.startsWith('http') ? icon : (account.user.name ?? 'N').slice(0, 1)}</span>}
      <span className="acct-text">
        <b>{account.user.name ?? 'Notion user'}</b>
        <span className="help">{[account.user.email, account.workspace.name && `workspace “${account.workspace.name}”`].filter(Boolean).join(' · ')}</span>
      </span>
      <button type="button" className="btn small" onClick={() => void signOut().then(() => toast('Signed out of Notion on this device.'))}>Sign out</button>
    </div>
  )
}

function SignedIn({ account, settings }: { account: Account; settings: Settings }) {
  const { link, otherWorkspace } = useSync()
  const toast = useToast()
  const unlink = async () => {
    await setLink(null)
    await clearSyncRecords()
  }
  return (
    <>
      <AccountLine account={account} />
      {otherWorkspace ? (
        <>
          <p className="sub">This device syncs with “{link!.title}”, which is in a different Notion workspace. Sign in to that workspace, or choose a database in this one.</p>
          <div className="row"><button type="button" className="btn" onClick={() => void unlink().then(() => toast('Choose a database in this workspace.'))}>Choose a database here</button></div>
        </>
      ) : link ? (
        <Linked link={link} onUnlink={unlink} />
      ) : (
        <Chooser account={account} settings={settings} />
      )}
    </>
  )
}

function Linked({ link, onUnlink }: { link: DatabaseLink; onUnlink: () => Promise<void> }) {
  const { status, syncNow, client } = useSync()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const running = status.state === 'running'
  const line = running
    ? status.progress?.total ? `Syncing… ${status.progress.done} of ${status.progress.total}` : 'Syncing…'
    : status.state === 'error' ? status.message
    : status.lastSuccess ? `Last synced ${when(status.lastSuccess)}.` : 'Not synced yet.'

  const remove = async () => {
    setBusy(true)
    try {
      await trashDatabase(client, link.databaseId)
      await onUnlink()
      toast('The Notion database is in Notion’s trash. The words are still on this device.')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Notion did not remove the database.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="set-row">
        <span className="lbl">Database</span>
        {link.url ? <a href={link.url} target="_blank" rel="noreferrer">{link.title}</a> : <span>{link.title}</span>}
      </div>
      <p className={status.state === 'error' ? 'sync-line bad' : 'sync-line'} role="status">
        <Icon name="sync" className={`sm${running ? ' spin' : ''}`} />
        {line}
      </p>
      <div className="row">
        <button type="button" className="btn primary" disabled={running || busy} onClick={() => void syncNow()}>Sync now</button>
        {link.url && <a className="btn" href={link.url} target="_blank" rel="noreferrer">Open in Notion</a>}
      </div>
      <p className="help">
        Each word is one row: meaning, example, status, stage, next review and strength in each direction. Changes sync on their own a few seconds after
        practice or editing. In Notion you can also type a new word in an empty row (it arrives in the Inbox here) or set Status to Paused or Learning.
        Remove words here in the app: a row deleted only in Notion is written again.
      </p>
      <div className="row">
        <button type="button" className="btn small" disabled={running || busy} onClick={() => void onUnlink().then(() => toast('Stopped syncing with this database. Nothing was removed.'))}>Use a different database</button>
        <ConfirmButton className="btn small danger" label="Remove the Notion database" confirmLabel="Move it to Notion’s trash" onConfirm={() => void remove()} />
      </div>
      <p className="help">Removing moves the whole database to Notion’s trash, where it can be restored. Words stay on this device.</p>
    </>
  )
}

function Chooser({ account, settings }: { account: Account; settings: Settings }) {
  const { client } = useSync()
  const toast = useToast()
  const [found, setFound] = useState<DatabaseLink[] | null>(null)
  const [pages, setPages] = useState<PageChoice[] | null>(null)
  const [error, setError] = useState('')
  const [parent, setParent] = useState('')
  const [title, setTitle] = useState(`Word Garden — ${settings.learner}`)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    Promise.all([findDatabases(client, account.workspace.id), sharedPages(client)])
      .then(([dbs, ps]) => {
        if (!live) return
        setFound(dbs)
        setPages(ps)
        setParent(ps[0]?.id ?? '')
      })
      .catch(e => live && setError(e instanceof Error ? e.message : 'Notion could not be reached.'))
    return () => { live = false }
  }, [client, account.workspace.id])

  const use = async (make: () => Promise<DatabaseLink>, msg: string) => {
    setBusy(true)
    try {
      const l = await make()
      await clearSyncRecords()
      await setLink(l)
      toast(msg)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  if (error) return <p className="sub">{error}</p>
  if (!found || !pages) return <p className="sub">Looking at your Notion pages…</p>

  return (
    <>
      {found.length > 0 && (
        <div className="field">
          <span className="lbl">Word Garden databases in this workspace</span>
          <ul className="list">
            {found.map(d => (
              <li key={d.dataSourceId}>
                <b>{d.title}</b>
                <button type="button" className="btn small primary" disabled={busy} onClick={() => void use(() => prepareDatabase(client, d), `Syncing with “${d.title}”.`)}>Use this one</button>
              </li>
            ))}
          </ul>
          <p className="help">Use the same database on every device, so they share one garden.</p>
        </div>
      )}
      {pages.length > 0 ? (
        <div className="field">
          <span className="lbl">{found.length ? 'Or make a new database' : 'Make the Word Garden database'}</span>
          <div className="set-row">
            <label htmlFor="nt-parent">Inside the page</label>
            <select id="nt-parent" className="input" value={parent} onChange={e => setParent(e.target.value)}>
              {pages.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </div>
          <div className="set-row">
            <label htmlFor="nt-title">Name</label>
            <input id="nt-title" className="input" value={title} onChange={e => setTitle(e.target.value)} />
          </div>
          <div className="row">
            <button type="button" className="btn primary" disabled={busy || !parent || !title.trim()} onClick={() => void use(() => createDatabase(client, parent, title.trim(), account.workspace.id), 'The database is ready. Sending the words…')}>
              {busy ? 'Working…' : 'Create the database'}
            </button>
          </div>
        </div>
      ) : (
        <p className="sub">Word Garden cannot see any Notion pages yet.</p>
      )}
      <p className="help">
        Missing a page? <a href={SIGN_IN_URL}>Choose pages in Notion again</a>: Notion shows its page picker, where you tick the pages Word Garden may use.
      </p>
    </>
  )
}
