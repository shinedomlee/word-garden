# Word Garden

A vocabulary trainer for Chris (age 9–12, bilingual, American English). Family members add the words
Chris meets; the app looks them up in open dictionaries and tests Chris in three directions on a
spaced-repetition schedule (FSRS).

Phases 1 and 2 are done: the full learning loop, stored in the browser (IndexedDB), plus a Notion
account that keeps every word and its progress in a Notion database. Google Sheets is phase 3. The
design is in the "Word Garden Blueprint" artifact.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173, plus a Network URL for the iPad on the same Wi-Fi
npm run dev:api    # optional, in a second terminal: the Notion server on :8788 (needs .dev.vars)
npm test           # unit tests (grading, spelling, syllables, dictionary, FSRS, planner, Notion sync, server)
npm run build      # type-check and build the installable app into dist/
npm run deploy     # build and publish to Cloudflare Pages, server included
```

`npm run dev` sends `/api/...` to `npm run dev:api`. Without it the app works as before and Settings says
the Notion server is not running.

### On the iPad

- **Quick try:** run `npm run dev` on the computer and open the printed *Network* address in Safari on
  the iPad (same Wi-Fi). Everything works except offline use and Home Screen install, which need HTTPS.
- **Real use:** publish with `npm run deploy` (below). Open the site in Safari, tap Share → Add to Home Screen.
- Every device that connects to the same Notion database shares one garden. Without Notion, use
  **Settings → Save a backup / Restore** to move data.

## Notion account (phase 2)

Signing in uses Notion's own sign-in page (OAuth). The Notion token stays on the server side, in an
encrypted, HttpOnly cookie. The browser talks to `/api/notion/...`, a small Cloudflare Pages Function
(`server/api.ts`) that only allows the few Notion calls the app needs.

### 1. Make a Notion integration (once)

1. Open notion.so/profile/integrations, choose **New integration**, and pick the **Public** type.
2. Fill in the name (Word Garden), and the website / privacy / terms addresses Notion asks for.
   For a family app, your site address is fine.
3. **Redirect URIs:** add `https://<your-project>.pages.dev/api/auth/callback`, and for local testing
   `http://localhost:5173/api/auth/callback`.
4. **Capabilities:** Read content, Update content, Insert content, and Read user information including
   email addresses.
5. Save, then copy the **OAuth client ID** and **OAuth client secret**.

### 2. Run it locally (optional)

Copy `.dev.vars.example` to `.dev.vars`, fill in the client ID, the secret, and a `SESSION_SECRET`
(`openssl rand -base64 32`). Run `npm run dev:api` and `npm run dev` in two terminals. `.dev.vars` is git-ignored.

### 3. Publish to Cloudflare Pages

The dashboard's drag-and-drop upload cannot run the server part, so publish with Wrangler:

```bash
npx wrangler login
npm run deploy                     # the first time, Wrangler offers to create the "word-garden" project
npx wrangler pages secret put NOTION_CLIENT_ID
npx wrangler pages secret put NOTION_CLIENT_SECRET
npx wrangler pages secret put SESSION_SECRET
npm run deploy                     # once more, so the new secrets are used
```

### 4. Connect

Settings → **Connect Notion**. Notion asks which pages Word Garden may use. Tick one page, for example
“Chris's words”. Back in the app, pick that page and **Create the database**. On a second device,
connect the same Notion account and choose **Use this one** for the existing database.

What syncs, and how:

- One row per word: Word, Meaning, Example, Status (Inbox / Learning / Paused), Stage, Next review,
  strength in days for each direction, Reviews, Forgotten, Added by, Added on, Met in, Tags, Updated.
  Two more columns, Word ID and App data, hold the exact word and schedule so another device can restore
  it. Leave those two alone.
- Sync runs when the app opens, about 15 seconds after practice or edits, when the device comes back
  online, and from **Sync now**. For each word, the newer side wins.
- In Notion you can type a new word into an empty row: it is looked up and arrives in the Inbox. You can
  also change Status to Paused or Learning.
- Remove words in the app. A row deleted only in Notion is written again at the next sync.
- **Remove the Notion database** moves the whole database to Notion's trash. Words stay on the device.
- The answer history (streaks, progress charts) stays on each device.
- **Sign out** signs out this device only. To remove Word Garden's access entirely, use Notion's
  Settings → Connections.

## What phase 1 does

| Area | What works |
|---|---|
| Add words | Look up a word (Free Dictionary API = Wiktionary data, plus Simple English Wiktionary for plain wording), tick one or more meanings (the first is the one Chris met; each has its own wording and example sentence; practice takes turns between them, and a retry re-asks the meaning that was missed), edit them, add sentence, tags, Watch-out note, memory hook. Syllables and stress are prefilled and editable. British spellings (harbour) are detected and verified against the dictionary. Paste a list → Inbox → review and approve. |
| Practice | Daily plan: most-forgotten reviews first, then up to 8 new words (none if more than 60 reviews wait), one direction per word per day, time limit. Meet (guess first, say it aloud), Hear it (typed dictation), See it (meaning choice for young cards, flip + self-grade later, every fifth a fill-in-the-blank choice), Recall it (definition + blanked sentence, letter hints). Missed cards come back a few cards later (up to three practice tries that do not change the schedule). |
| Grading | Typed answers graded automatically: wrong → Again; hint, slow or one letter off (6+ letters) → Hard; right → Good; fast and stable → Easy. British spellings count as right with a note. Answer fields turn off autocorrect. |
| Garden | Tiles by stage (Seed → Mastered, weakest direction counts), due drops, filters, search, per-direction strength bars, edit, pause, remove. |
| Progress | Words, mastered, right-first-time vs target, practice days, 7-day forecast, accuracy by direction, tricky words, spelling slips by pattern. |
| Settings | Name, new words per day, session length, target recall, directions, voice (US/UK), accept British spellings, backup/restore, erase. |
| Notion | Sign in with Notion; create, use or remove the Word Garden database; two-way sync of words, status and schedules; words typed into Notion arrive in the Inbox. |
| App | Installable PWA, offline after first load; recorded pronunciations are cached once played. |

## Code map

```
src/lib/fsrs.ts        FSRS-7 via ts-fsrs; strength = days until recall falls to 90%
src/lib/session.ts     daily planner (pure, tested)
src/lib/grading.ts     answer checking, grades, spelling-slip patterns, look-alikes
src/lib/dictionary.ts  Free Dictionary API + Simple English Wiktionary parsers
src/lib/spelling.ts    British spelling candidates
src/lib/syllables.ts   syllables (TeX hyphenation patterns) and stress from IPA
src/lib/db.ts          IndexedDB (Dexie): words, cards, reviews, settings, lookups, sync records, backup
src/lib/notion.ts      Notion calls through /api (rate-limited queue), databases, pages
src/lib/notionSchema.ts  database columns, word ↔ row conversion
src/lib/notionSync.ts  two-way sync: plan (pure, tested) and run
src/sync.tsx           Notion account state and automatic sync for the whole app
server/api.ts          Notion sign-in (OAuth), encrypted session cookie, Notion proxy
functions/api/         Cloudflare Pages Function that runs server/api.ts
src/lib/stats.ts       stages, streak, forecast, progress numbers
src/screens/*          Today, Session, Garden, AddWords, Progress, Settings
scripts/make-icons.py  draws the app icons (npm run icons)
```

## Credits

Definitions and examples: Wiktionary and Simple English Wiktionary (CC BY-SA), via the
[Free Dictionary API](https://dictionaryapi.dev/) and the MediaWiki API. Scheduling:
[ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) (MIT). Syllables:
[hyphen](https://github.com/ytiurin/hyphen) (ISC). Font: Andika (SIL Open Font License).
