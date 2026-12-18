# Word Garden

A vocabulary trainer for Chris (age 9–12, bilingual, American English). Family members add the words
Chris meets; the app looks them up in open dictionaries and tests Chris in three directions (hear it, see it, recall it), plus a fourth that can be turned on
(use it in a sentence of Chris's own, checked by AI), on a spaced-repetition schedule (FSRS).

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
npm run deploy     # build and publish to Cloudflare Pages (production), server included
```

`npm run dev` sends `/api/...` to `npm run dev:api`. Without it the app works as before and Settings says
the Notion server is not running.

### On the iPad

- **Quick try:** run `npm run dev` on the computer and open the printed *Network* address in Safari on
  the iPad (same Wi-Fi). Everything works except offline use and Home Screen install, which need HTTPS.
- **Real use:** publish with `npm run deploy` (below). Open the site in Safari, tap Share → Add to Home Screen.
- Every device that connects to the same Notion database shares one garden. Without Notion, use
  **Settings → Save a backup / Restore** to move data.

### Turn off typing help on the iPad

The fields Chris types in during practice (spelling, missing word, Use it, and the sentence on a new word)
ask Safari for no auto-correct, spell check, auto-capitals or suggestions. A web page can only ask: the
suggestion bar above the keyboard may still show. To be sure, on Chris's iPad open **Settings → General →
Keyboard** and turn off **Auto-Correction**, **Predictive Text**, **Check Spelling** and
**Auto-Capitalization**. These apply to every app on that iPad.
(On an iPad with Apple Intelligence, selected text also offers *Writing Tools*. We found no way for a
web page to turn those off.)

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

The dashboard's drag-and-drop upload cannot run the server part, so publish with Wrangler. The deploy
script always publishes to the `main` branch, which is the project's production (live) version; deploys
from other branch names would only make preview copies:

```bash
npx wrangler login
npm run deploy                     # the first time, Wrangler offers to create the "word-garden" project
npx wrangler pages secret put NOTION_CLIENT_ID
npx wrangler pages secret put NOTION_CLIENT_SECRET
npx wrangler pages secret put SESSION_SECRET
npx wrangler pages secret put ANTHROPIC_API_KEY   # optional: the sentence checker with Claude
npx wrangler pages secret put GEMINI_API_KEY      # optional: the sentence checker with Gemini (used if both are set)
npx wrangler pages secret put ALLOWED_EMAILS      # with either key or the voice key: family Notion emails, comma-separated
npx wrangler pages secret put GOOGLE_TTS_API_KEY  # optional: the natural voice (also needs the SPEECH store, see below)
npm run deploy                     # once more, so the new secrets are used
```

### 4. Connect

Settings → **Connect Notion**. Notion asks which pages Word Garden may use. Tick one page, for example
“Chris's words”. Back in the app, pick that page and **Create the database**. On a second device,
connect the same Notion account and choose **Use this one** for the existing database.

What syncs, and how:

- One row per word: Word, Meaning, Example, Status (Inbox / Learning / Paused), Stage, Next review,
  strength in days for each direction (Hear it, See it, Recall it, Use it), Reviews, Forgotten, Added by, Added on, Met in, Tags, Updated.
  Two more columns, Word ID and App data, hold the exact word and schedule so another device can restore
  it. Leave those two alone. A column added in a newer version of the app (such as Use it (days)) is
  added to an existing database at the next sync.
- Sync runs when the app opens, about 15 seconds after practice or edits, when the device comes back
  online, and from **Sync now**. For each word, the newer side wins.
- In Notion you can type a new word into an empty row: it is looked up and arrives in the Inbox. You can
  also change Status to Paused or Learning.
- Remove words in the app. A row deleted only in Notion is written again at the next sync.
- **Remove the Notion database** moves the whole database to Notion's trash. Words stay on the device.
- The answer history (streaks, progress charts) stays on each device.
- **Sentence checker (optional).** Off unless an AI key is set; then the Use it direction can be turned
  on. Either key, together with `ALLOWED_EMAILS`, turns it on:
  - `GEMINI_API_KEY`: Google Gemini (thinking level LOW). Note that Google's Gemini API terms require
    users to be 18 or older and do not allow apps likely used by under-18s; that is the family's call.
    On Gemini's free tier Google may use what is sent to improve its products, so use a paid key.
  - `ANTHROPIC_API_KEY`: Claude (low effort).

  **Choosing the model.** Settings → *AI model for Use it* lists the models of the keys that are set,
  on each device (shown once the checker is ready for the device's account):

  | Model | Key | Notes |
  |---|---|---|
  | Gemini 3.8 Flash (`gemini-3.8-flash`) | Gemini | Default |
  | Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`) | Gemini | Cheapest Gemini |
  | Gemini 4 Hydrogen (`gemini-4-hydrogen`) | Gemini | The default before the model could be chosen |
  | Claude Haiku 5.5 (`claude-haiku-5-5`) | Claude | Default without a Gemini key |
  | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | Claude | Costs more |

  Google's prices per million tokens (input / output, December 2026): 3.8 Flash $0.75 / $3.75 until
  31 December 2026, then $1.50 / $7.50; 3.5 Flash-Lite $0.30 / $2.50; 4 Hydrogen $1.50 / $7.50. With both
  keys set, both families are listed. The list is `CHECK_MODELS` in `server/checkModels.ts`; the server
  only ever calls a model on it, and a device whose choice is no longer listed uses the default.

  Both get the same instructions and give the same kind of answer. Only the word, its meanings and part of speech,
  and Chris's sentence are sent. Anyone can sign in with their own Notion account, so only the accounts listed in
  `ALLOWED_EMAILS` can use the checker. Each call costs a little, and the app has no daily cap of its own.
  Set a monthly spend limit in the Claude Console. For Gemini, Google Cloud budgets only send alerts, so
  also set a daily request quota for the Generative Language API in the key's Google Cloud project
  (APIs & Services → Quotas), which is a hard cap. If the checker stops answering, the server log
  (`npx wrangler pages deployment tail`) shows why, with the model's name and Google's reason (never the
  key). The app gets "503" whatever the reason, so read the log: "Gemini answered 503" means the model
  is busy (choose another in Settings), 429 means over a rate limit or quota, 404 a model that no longer
  exists, 400 or 403 a key or model problem. When a check fails, the rest of that practice's Use-it
  cards wait for another day.

  **Turn on Use it in Settings.** Settings → Directions → *Use it (AI-checked sentence)* turns the
  direction on or off on that device (off by default; restoring a backup keeps the device's choice). It
  can always be turned off, but turned on only when the checker is ready for the device's Notion account.
  Below it, Settings says which model is used ("Ready: Gemini 3.8 Flash checks …") or what is missing. When it is
  off, practice does not contact the checker at all.

  **Is it working?** Settings shows "Ready: …" on a device where it is. On a device connected to Notion,
  `/api/check-sentence` should show `"available":true` with the list of models.
  To try one real check, open the browser console on the site and run:

  ```js
  fetch('/api/check-sentence', { method: 'POST', headers: { 'x-word-garden': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ word: 'bank', meaning: 'the land along the side of a river', pos: 'noun', otherMeanings: ['a place that keeps money for people'], sentence: 'I put my money in the bank.' }) }).then(r => r.json()).then(console.log)
  ```

  (Add `model: 'gemini-3.5-flash-lite'` to try a particular model.)
  The answer should have `checks.meaning` "other" (the money meaning) and a tip. In practice, the three
  checks shown after Chris's sentence on a Use-it card mean the checker answered.
  To turn the checker off, delete every key that is set (`npx wrangler pages secret delete GEMINI_API_KEY`, and the same for `ANTHROPIC_API_KEY`) and deploy.
- **Natural voice (optional).** Words, phrases and sentences are played by a natural Google voice
  (Cloud Text-to-Speech, Chirp 3 HD voice "Kore", American or British to match Settings → Voice). The
  server makes each text into a sound once and keeps it for every device, and each device keeps the
  sounds it has played, so they also play offline. Without it, or when it cannot answer, the app plays
  what it played before: the dictionary's recording of the word, else the device's own voice. After a
  failed sound it waits 5 minutes before asking the server again, so the next words are not held up;
  sounds already kept on the device still play meanwhile. Moving to the next card drops a sound that is
  still on its way.

  **Cost.** Google makes 1,000,000 characters a month free for this voice and then charges for every
  character (about $30 per million); it does not stop on its own. So the server counts the characters it
  sends each month and stops making new sounds at 900,000. Sounds already made still play, and new ones
  use the old voices until the next month (Pacific time, like Google's billing). Settings → Voice shows
  this month's count. A garden of 500 words with their sentences is roughly 50,000 characters. A text is
  made once and then kept; only a try that failed or was asked twice at the same moment is counted again.
  The count is kept in the SPEECH store, so the voice stays off until that store is set up. The other
  100,000 characters are a safety margin: the store is not an exact counter, and the free characters may
  be shared with any other Text-to-Speech use on the same billing account. As a second guard, set a
  budget alert in Google Cloud (Billing → Budgets & alerts, for example $1); it only sends an email.
  Cloudflare's free plan allows 1,000 writes a day to the store, and each new sound takes 2, so after
  about 500 new sounds in a day the old voices are used until the next day (UTC).

  **Set up:**
  1. In the [Google Cloud console](https://console.cloud.google.com), create a project for the voice,
     with billing turned on (Google requires billing for Text-to-Speech, even within the free characters).
     Use a project of its own, so turning on billing does not change the project behind a Gemini key.
  2. APIs & Services → enable **Cloud Text-to-Speech API**. Credentials → Create credentials → API key,
     and restrict the key to the Cloud Text-to-Speech API.
  3. Create the store and the secret, then deploy:

     ```bash
     npx wrangler kv namespace create SPEECH            # prints an id: put it in wrangler.toml (see the comment there)
     npx wrangler pages secret put GOOGLE_TTS_API_KEY   # paste the key when asked
     npm run deploy
     ```

  Only the accounts in `ALLOWED_EMAILS` can use the voice. Only the text to be spoken is sent to Google:
  words, phrases, example sentences and the checker's better version of Chris's sentence. The text is in
  the request's address (so the device can keep the sound), which the live server log shows. **Is it
  working?** Settings → Voice says "Natural voice (Google) is on" with the count, and the Add words
  editor shows a "Natural voice" chip. If it stops, the server log (`npx wrangler pages deployment tail`)
  shows why, for example "Text-to-Speech answered 403" for a key that is wrong or not allowed to use the
  API. Changing the voice: `SPEECH_VOICE` in `server/speech.ts`, then raise `SPEECH_VERSION` in
  `src/lib/shared.ts` so the sounds kept in the old voice are not used. To turn it off, delete the
  secret (`npx wrangler pages secret delete GOOGLE_TTS_API_KEY`) and deploy.
- **Sign out** signs out this device only. To remove Word Garden's access entirely, use Notion's
  Settings → Connections.

### Parent password

Settings → *Parent password* sets 4 to 8 digits. From then on, opening Settings, and pausing or removing a
word (Garden, Inbox), asks for them. Practice, adding, editing and resuming words stay open. One right
entry lasts until that screen is left or the app goes to the background. After five wrong tries the next
one waits a minute.

- **One password per Notion database.** The sign-in is a Notion user, but the garden is the database, and
  several devices can share it. So the password is kept there, in a row called “Parent password (delete this
  row to reset it)”, and every device linked to that database asks for the same one after its next sync. It
  needs a linked database and a connection to set, change or remove; checking it works offline.
- **The digits are not stored**, only a salted hash of them (PBKDF2, 600,000 rounds).
- **Forgotten?** Delete that row in Notion, then open Settings → *Forgot the password?* → **Sync now**.
  If the whole database was deleted, restore it from Notion's trash first.
- **It is a child lock, not strong security.** Whoever can open the database can delete the row, so check
  that the Notion app and Safari on the child's iPad are not signed in to Notion. (Word Garden's own
  connection keeps working after signing out there.) Clearing the website's data also starts the app afresh.

## What phase 1 does

| Area | What works |
|---|---|
| Add words | Look up a word (Free Dictionary API = Wiktionary data, plus Simple English Wiktionary for plain wording), tick one or more meanings (the first is the one Chris met; each has its own wording and example sentence; practice takes turns between them, and a retry re-asks the meaning that was missed), edit them, add sentence, tags, Watch-out note, memory hook. Syllables and stress are prefilled and editable. British spellings (harbour) are detected and verified against the dictionary. Paste a list → Inbox → review and approve. |
| Practice | Each pomodoro is filled from the [day's goal](#the-days-goal): most-forgotten reviews first (a first Use-it sentence counts as on time, not forgotten, so it comes after cards that are slipping), then new words (about a minute each), one direction per word per day. Meet (guess first, say it aloud), Hear it (typed dictation), See it (meaning choice for young cards, flip + self-grade later, every fifth a fill-in-the-blank choice), Recall it (definition + blanked sentence, letter hints), Use it when it is on (Chris writes a sentence; see Use it below). Whenever the word is hidden, it is also blanked in the meaning shown (“If there is an _____, a disease…”), with its other spellings and, for a phrase, its key word. In meaning choices each option hides its own word, and the wrong options are picked to look like the right one (all with a blank, or all without), so the blank is not a clue. Missed cards come back a few cards later (up to three practice tries that do not change the schedule; one for a sentence). |
| Pomodoros | Practice runs in blocks of 10, 15 (default), 20 or 25 minutes. Nothing goes into the garden, the streak or Notion until the block finishes: then its answers and new words are saved together, and the last screen says so, shows what is left of the day's goal, and offers **Start another** (when something is left) or **Take a break**. Leaving earlier asks first, because the block's answers are lost. The clock counts only while the app is on screen and stops after 2 minutes without a tap or key. When the time is up, only the checks and extra tries of words already started are still asked. When the cards run out first, the block finishes early and is saved. If the app is closed in the middle, Today offers **Continue your pomodoro** for the rest of that day (extra tries that were waiting are not brought back); after that the block is dropped, unless its time was already up or nothing was left of the day's goal. A new version of the app waits until practice is closed. If the browser or the iPad reloads the page by itself while a card is on screen (a white flash), the app goes straight back to practice and keeps the answers; It goes back at most 5 times in 10 minutes. Settings says how often the page restarted in the last week, and the likely cause. A pomodoro whose time was already up is saved on Today as before, not continued. |
| Grading | Typed answers graded automatically: wrong → Again; hint, slow or one letter off (6+ letters) → Hard; right → Good; fast and stable → Easy. British spellings count as right with a note. The fields Chris types in during practice ask for no typing help (see [Turn off typing help on the iPad](#turn-off-typing-help-on-the-ipad)). |
| Garden | Tiles by stage (Seed → Mastered, weakest direction counts; a Use-it card not asked yet keeps a word from Mastered without lowering it), due drops, filters, search, per-direction strength bars, edit, pause, remove. |
| Progress | Words, mastered, right-first-time vs target, practice days (any practice) and the streak (whole goals), 7-day forecast, accuracy by direction, tricky words, spelling slips by pattern. |
| Mastery forecast | Today's Garden card shows the share of words expected to be Mastered in 1, 3, 6 and 12 months, and when every word will have been met; each word in the Garden says when it is likely to be Mastered. The coming year is played forward 11 times from the real card states with the app's own planner and scheduler (new words per day, review limit, one direction per word per day), assuming Chris finishes every day's goal and is right as often as the scheduler predicts (85% for a card's first answer); the middle outcome is shown. It runs in a background worker and is worked out again when the garden, the settings or the day change. It is a guide, not a promise: a slip can send a Mastered word back a stage or more, so the whole garden is rarely Mastered at once. |
| Settings | Name, new words per day (0–30), review limit (20–150; on each device, like the other practice settings), pomodoro length (10, 15, 20 or 25 min; each device has its own), target recall, directions (Hear it, See it, Recall it; Use it when the sentence checker is ready), AI model for Use it (when the checker is ready), voice (US/UK; says whether the natural voice is on and this month's characters), accept British spellings, [parent password](#parent-password), backup/restore, erase. |
| Irregular forms | An irregular past tense, past participle or plural (went, gone, mice) is learned as a word of its own, in every direction, linked to its base word: its meaning is the base word's, and “past tense of “go” · go · went · gone” is shown with it. Typing “went” sets this up from a built-in list of 146 common irregular verbs and 61 plurals (“Add as a plain word” is one tap away). Adding a base word such as “go” offers its forms as extra words. Recall asks “Which word is the past tense of “go”?” with a frame (“Yesterday, I ___.”); See asks “went: what is it?” with the true link and three false ones. Garden filter and a Notion “Irregular form of” column. |
| Phrases | Phrasal verbs (look at), fixed expressions (last but not least), group words (a herd of) and word pairs (make a decision) are added like words. Meanings come from Wiktionary, or from a built-in list of 52 group words such as herd, flock, bale and loaf. Example sentences that really use the phrase come from Tatoeba through the app's server. Each phrase has a key word (look AT, a HERD of), which the parent can change. Recall becomes Fill the gap: “Look ___ this cool mushroom.” with choices from the same family (at, for, after) while the phrase is new, and typing once it is known. Hear it types the whole phrase. Garden filter Phrases. |
| Example sentences | Every new word, form and phrase gets up to 4 real sentences from Tatoeba that use it, after the dictionary's own example (editable; credited). Editing an older word without sentences offers some. Practice takes turns between the sentences. |
| Use it | A fourth direction, off by default: Chris writes a sentence of their own with the word. A word's first Use-it card is due from the day after Chris meets it, and is asked once the word's other directions have had their turn (usually several days later). Turning Use it on gives the words already met their first sentence 3 a day, the words met longest ago first, so a garden of known words does not flood practice (Garden shows when each starts). Each sentence takes about a minute of the session. A word's first sentence is its last choice among the directions due that day, and counts as on time rather than forgotten, so when practice is short of time it waits behind cards Chris is forgetting (it comes when there is room). The day's sentences are spread among the other cards, not bunched. A word too long for the checker (over 60 characters) gets no Use-it card. When it is on it counts toward the word's stage like the other directions. "Show me an example" shows one of the word's sentences; a right sentence written after that counts as Hard. One more try after a wrong sentence. Instant checks first (uses the word or a form of it, 5+ words, not copied, not the word repeated); then the AI checker (the Gemini or Claude model chosen in Settings) checks three things separately: the grammar, whether the sentence makes sense, and which meaning of the word it uses (the one asked for, clearly another one, or not clear). The card always says which meaning to use, with its part of speech, and the checker is told the word's other meanings in the app so it can tell them apart. Forms of the word count (mice, glimpses, went); using it as another part of speech counts unless that use is one of the other meanings. A word used in a way that fits none of its meanings counts as not making sense. The app decides the verdict from the three checks: another meaning, or a sentence that makes no sense → wrong (Again); a grammar slip, or a sentence that does not show the meaning → almost (Hard); otherwise correct (Good). The feedback shows the three checks, a short tip and a better version; a correct sentence is kept as the word's own sentence if it has none yet. Needs `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`, plus `ALLOWED_EMAILS`, a device signed in with one of those Notion accounts, and Use it turned on in Settings → Directions. When the checker cannot answer (offline, server down, a failed check), Use-it cards wait for another day without changing their schedule, and the end of practice says how many waited. Notion column Use it (days). |
| Notion | Sign in with Notion; create, use or remove the Word Garden database; two-way sync of words, status and schedules; words typed into Notion arrive in the Inbox. |
| Voice | Natural Google voice for words, phrases and sentences when it is set up (see Natural voice above); else the dictionary's recording of the word in the chosen accent, else the device's own voice. One sound at a time: a new one stops the one before, and a sound that arrives late is not played over the next card. The Add words editor shows which voice plays the word. |
| App | Installable PWA, offline after first load; recorded pronunciations and natural-voice sounds are kept once played. |

### The day's goal

The goal is fixed by the plan, not by the time: every review due that day, plus the new words per day (8 by default). Today shows it with about how many pomodoros it takes (20 seconds a review, a minute a sentence or a new word), worked out again after each one.

- **Review limit** (60 by default): a day with more reviews than this gets no new words. The reviews already done that day count too, so new words do not come back halfway. The limit never hides reviews. (Removing a word also removes its reviews, so that can bring a heavy day back under the limit.)
- **Streak:** a day counts only when its whole goal is done. Finished pomodoros are saved either way. A day that has counted stays counted, even if words are added later. A pomodoro belongs to the day it was started. A day with nothing planned counts if the app is opened.
- **Sentence checker down:** the device remembers that for the day. Its Use it cards wait for another day, do not hold the goal up, and still count toward the review limit; Today says how many wait. The next pomodoro that day asks the checker again.
- Days up to and including the one when a device first got daily goals keep the older rule: any practice counted.
- The finished days are kept on each device and in its backup, like the answer history. They do not go to Notion. On a second device the same day, the goal counts only the words answered there as done.

The review limit decides how long the days get, more than the new words per day do. Rough averages for days 31 to 180, from a simulation with the app's planner (8 new words a day, 90% target recall, plenty of words). Later the new words get fewer, because more known words come back:

| Review limit | Minutes a day | New words a day | Minutes with Use it on | New words with Use it on |
|---|---|---|---|---|
| 30 | 13 | 1.4 | 20 | 1.1 |
| 40 | 17 | 1.8 | 25 | 1.4 |
| 60 | 24 | 2.6 | 35 | 1.9 |
| 80 | 31 | 3.3 | 46 | 2.5 |
| 100 | 37 | 4.2 | 54 | 2.8 |
| 150 | 52 | 6.2 | 80 | 4.6 |

## Code map

```
src/lib/fsrs.ts        FSRS-7 via ts-fsrs; strength = days until recall falls to 90%
src/lib/session.ts     the day's goal, and the planner that fills a pomodoro from it (pure, tested)
src/lib/pomodoro.ts    one block of practice: its clock, its answers kept apart until it is saved, the goal's texts (pure, tested);
                       db.ts stores and saves it, src/usePracticeClock.ts runs the clock
src/appUpdate.ts       a new version of the app waits until practice is closed
src/lib/restart.ts     notes in the tab's own memory that tell a reload during practice, take Chris back to it, and say why (pure, tested)
src/lib/grading.ts     answer checking, grades, spelling-slip patterns, look-alikes
src/lib/dictionary.ts  Free Dictionary API + Simple English Wiktionary parsers
src/lib/spelling.ts    British spelling candidates
src/lib/syllables.ts   syllables (TeX hyphenation patterns) and stress from IPA
src/lib/db.ts          IndexedDB (Dexie): words, cards, reviews, settings, finished goals, lookups, sync records, backup
src/lib/notion.ts      Notion calls through /api (rate-limited queue), databases, pages
src/lib/notionSchema.ts  database columns, word ↔ row conversion
src/lib/notionSync.ts  two-way sync: plan (pure, tested) and run
src/lib/parentLock.ts  the parent password: hash, wrong tries, its row in Notion (src/parentLock.tsx: on screen)
src/sync.tsx           Notion account state and automatic sync for the whole app
server/api.ts          Notion sign-in (OAuth), encrypted session cookie, Notion proxy
functions/api/         Cloudflare Pages Function that runs server/api.ts
src/lib/stats.ts       stages, streak, forecast, progress numbers
src/lib/forecast.ts    mastery forecast: the year played forward with the planner and scheduler (pure, tested);
                       run by forecast.worker.ts, shared by Today and Garden through src/useForecast.ts
src/lib/irregular.ts   irregular verbs and plurals: suggestions, "went" → go
src/lib/phrases.ts     phrases: key word, gap text, group words, choices
src/lib/sentences.ts   example sentences from Tatoeba (through server/api.ts)
src/lib/wordUse.ts     is a word used in a sentence; instant sentence checks; grades
src/lib/sentenceCheck.ts  asks the server's sentence checker
src/lib/audio.ts       sounds: which to try (pure, tested), the natural voice with its rest, one sound at a time
server/speech.ts       the natural voice: Google request (pure), one injected call, kept sounds and the monthly count
server/sentenceCheck.ts   the checker's shared prompt, schema and verdict + the Claude request (pure) + one injected call
server/geminiCheck.ts     the same check on Gemini (pure request and verdict) + one injected fetch
server/checkModels.ts     the models the checker offers (pure)
src/screens/*          Today, Session, Garden, AddWords, Progress, Settings
scripts/make-icons.py  draws the app icons (npm run icons)
```

## Credits

Definitions and examples: Wiktionary and Simple English Wiktionary (CC BY-SA), via the
[Free Dictionary API](https://dictionaryapi.dev/) and the MediaWiki API. Scheduling:
[ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) (MIT). Syllables:
[hyphen](https://github.com/ytiurin/hyphen) (ISC). Example sentences for phrases: [Tatoeba](https://tatoeba.org) (CC BY 2.0 FR). Natural voice:
[Google Cloud Text-to-Speech](https://cloud.google.com/text-to-speech). Font: Andika (SIL Open Font License).
