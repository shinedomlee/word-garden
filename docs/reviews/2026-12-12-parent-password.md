# Review: parent password (2026-12-12)

**Family's request:** a parent password of 4 to 8 digits, so that Settings cannot be changed without it, kept
in the Notion database if possible (Chris is not supposed to see Notion).

**Answers to the family's questions.** One Notion database is not quite one account: the sign-in is a Notion
user, the garden is the database, and several devices can share it. So the password belongs to the database.
It can be stored there, as a salted hash and not as digits. Whoever can open the database can delete its row:
it is a child lock, and that row is also the way out of a forgotten password.

**Decided with the family:** it protects all of Settings, and pausing and removing words.

**Design.**
- `src/lib/parentLock.ts`: digits check, hash (PBKDF2-SHA-256, 600,000 rounds), wrong tries, and which
  password counts after a sync (`nextLock`, pure). Setting and removing write to Notion first, then to the
  copy on the device, so there is nothing to merge.
- `src/lib/notionSchema.ts`: the row. It has a Word ID but no word data, so older copies of the app leave it
  alone. `src/lib/notionSync.ts` takes it out before words are planned.
- `src/parentLock.tsx`, `src/screens/ParentPanel.tsx`: the lock over Settings, the question before pausing
  or removing, and the section that sets the password. The field is a text field with hidden digits, so that
  the iPad does not offer to save them.

**Tests:** `tests/parentLock.test.ts` (25), written first, against a pretend Notion.

**Third-party review.** A subagent that knew the requirements, not the design, found no way around the lock
inside the app, and reported 10 findings. Each was checked against the code first.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | After a start without a connection, the app never asked again who is signed in, so the way out of a forgotten password (and sync itself) stayed dead until a restart. | Real, and older than this change. It asks again when the connection or the app comes back, and there is a **Try again** button. |
| 2 | A failed save said "Sync will try again later", which it does not. | Real. It says that the password was not changed. |
| 3 | Changing the database while the password was being saved carried it over. | Real, tested. The copy is stored only if nothing else changed it meanwhile. |
| 4 | "Changed here since" was decided by clock times, so a clock that had been wrong blocked the reset. | Real, tested. Times are no longer compared. |
| 5 | If the whole database was deleted, there is no row to delete. | The lock screen and README say to restore the database from Notion's trash first. |
| 6 | Leaving the app during the check could leave Settings unlocked. | Real. It stays locked. |
| 7 | With two password rows and a failure half way, an older password could come back. | Real, tested. The newest row goes last. |
| 8 | A screen reader would announce the countdown every second. | Real. It is announced once, and the field keeps its focus. |
| 9 | A storage failure made Pause and Remove do nothing, unseen; few logs. | Real. A message is shown; set, removed and five wrong tries are logged. |
| 10 | Missing tests for 3, 4 and 7, and none for the screens. | Added for 3, 4 and 7. The screens were checked in the browser; the project has no screen tests yet. |

**Checked in the browser** (test copy with a pretend Notion, iPad and phone size): set with mismatched and
too short entries, lock and unlock, background, pause, remove (Garden and Inbox), five wrong tries with a
reload, offline, reconnecting, and the reset by deleting the row.

**Not checked:**
- The real Notion, and the real iPad (number pad, hidden digits, VoiceOver).
- **Restore from a backup** with a password set: if a device hides the page while its file picker is open,
  Settings lock and the chosen file is lost. The way round is to remove the password, restore, and set it again.
- If Notion's list did not show a new row at once, a sync right after setting the password would turn it off
  until the next sync.
