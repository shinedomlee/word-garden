# Review: Use it, a fourth direction (2026-12-03)

**Family's request:** the AI sentence feedback had never appeared for Chris. Make writing a sentence a kind of review card of its own, like Hear it, See it and Recall it.

**Why it never appeared:** the old sentence question replaced a Recall review only for a word with a week or more of Recall strength, on every other review, and only with the checker ready and the Settings switch on. For a word answered right every time, that is the 4th Recall review, about 4 months after meeting the word.

**Family's choices:**
- When it starts: the day after meeting the word.
- Counts toward the stage: yes, when it is on.
- Without the checker: the card waits for another day.
- The old sentence question: replaced.

**Change:**
- **Direction `use`** ("Use it", pencil icon). Off by default and set per device. It can be turned on only when the checker is ready on that device. It has its own card for each word, its own row on Progress and its own line in the Garden word detail, plus the Notion column "Use it (days)". That column is added to existing databases at the next sync.
- **Practice** (`session.ts`, `Session.tsx`):
  - A sentence takes 60 s of the session's time; other reviews take 20 s.
  - After a wrong sentence there is one more try (other directions get three).
  - "Show me an example" shows one of the word's sentences. A right sentence written after it counts as Hard.
  - Without the checker the card waits:
    - At the start of practice, the plan leaves Use-it cards out (`planSettings`).
    - If a check fails during practice, `dropUseSteps` takes out that card and the rest of the session's Use-it cards without changing their schedule.
    - The summary says how many cards waited.
- **Stage** (`stats.ts`): a Use-it card counts like the other directions. A Use-it card that has never been asked does not lower the stage, but the word cannot be Mastered until it has been asked.
- **Existing gardens** (`db.ts`, `notionSync.ts`):
  - Every word gets a Use-it card from `missingCards` and `addMissingCards`. This runs at startup, after a sync that received rows, and on restore.
  - A Notion row from an older app keeps this device's Use-it card (`mergeCards`).
  - Restoring a backup keeps this device's Use it on/off.
- **Removed:** the old sentence-instead-of-Recall question and its Settings switch (`sentenceQuestions`, `wantsOwnSentence`, `alternates`, `turnFor`).

**Checks in the browser** (test copy at 127.0.0.1:5180, with the checker stubbed in the page; no real AI calls):
- With Use it on:
  - Today shows the sentence cards.
  - Practice shows "Use it · first time | Make a sentence with glimpse | Use it with this meaning (noun)…".
  - "Show me an example" works.
  - A stubbed "almost" verdict shows the three checks, the tip and the better version, and is graded Hard.
- Checker failing during practice:
  - The card says it waits for another day.
  - The remaining Use-it cards are taken out (6 steps became 3).
  - The summary says "4 Use-it cards wait for another day".
- After the fixes below:
  - A tap on the locked checkbox gives the reason ("The Word Garden server can't be reached right now…").
  - Turning Use it on gave 5 unasked words their first sentence: 3 today and 2 tomorrow, the words met earliest first. A started card kept its date.
  - Garden says "Use it · not started · starts tomorrow".

A third-party reviewer (subagent) read the code against the requirements. It confirmed these work as intended:
- `mergeCards` and `pullRow`.
- `addMissingCards`, both at startup and after a sync.
- Restore keeping this device's choice.
- `planSettings`, `retryLimit` and `gradeForVerdict`.
- The "keep at least one direction" rule ignoring Use it.
- The Notion column being added to existing databases.
- The forecast key including the directions.

Its findings:

| # | Finding | Kind | Resolution |
|---|---------|------|------------|
| 1 | A word too long for the checker (over 60 characters) had a Use-it card that could never be answered. Never-answered cards come first, so the card took the word's slot every day and its other directions were never asked. Its failure also took out every later Use-it card in the session, and the card wrongly said the checker was down. | Bug (rare) | Such a word gets no Use-it card (`missingCards` uses `fitsChecker`). The client trims everything else it sends to fit the server's limits, so no other check fails for one word only. Tested. |
| 2 | The cap on first sentences (max(3, new words a day)) applied to each plan, not each day: every new session that day started a few more. | Bug | Cap removed. Turning Use it on now gives the words already met their first-sentence days up front, 3 a day, the words met longest ago first (`spreadFirstSentences`, `saveDirections`). The dates are on the cards, so any number of sessions agree. Tested. |
| 3 | With the cap equal to the new-words pace, the backlog of known words never shrank, and a newly met word waited weeks for its first sentence. That went against "the day after meeting". | Design bug | Fixed by #2: words met after Use it is on keep the day after meeting and never queue behind the backlog. Tested. |
| 4 | Garden, the 7-day chart and "Due today" counted every queued first sentence as due today, and Garden said "starts in a few minutes". | Display | Fixed by #2: the spread dates are real due dates, so every screen shows them ("starts tomorrow"). The Today count while the checker is offline still includes sentences; kept, because the session says why they waited. |
| 5 | After its first sentence, a known word's stage follows the new Use-it card's few days of strength, so a Mastered word drops to Sprout or Growing for a while. | Product question | Follows from "counts toward the stage" (weakest direction). Raised with the family; not changed. |
| 6 | The "waited" count included a retry of a card already answered and retries of other answered cards. The logic sat in the screen without tests, and skipped the end-of-time check. | Bug (count) | Pure `dropUseSteps` counts only cards not answered yet. The screen moves on through the same `advance` as Next, so the time limit still applies. Tested. |
| 7 | A word met today that got its Use-it card later (restore, sync from an older app) could be asked for a sentence the same day. | Bug (rare) | `missingCards` dates a met word's new card from the day after it was met (`meetingDue`). Tested. |
| 8 | Old wording ("sentence question") in comments and test names. The old `sentenceQuestions` key stays in saved settings. | Leftovers | Wording fixed. The key is kept: nothing reads it, and dropping unknown keys could lose settings from a newer app on restore. |
| 9 | Tapping the locked Use it checkbox did nothing. | Accessibility | A toast gives the reason (the same text as the help line). Checked in the browser. |
| 10 | Missing tests: forecast with Use it on, the Notion column, the cap across sessions, an unfit word, the checker failing during practice. | Test gaps | Added: forecast with Use it on, the Notion column, sessions on the same day, an unfit word, `dropUseSteps`, turning Use it on, restore with Use it on. |

**Not covered by tests:** the Settings toast and the session screen wiring (checked in the browser instead), and a word edited to over 60 characters after it already has a Use-it card. That card still behaves as in finding 1 (it waits each day and takes the session's other Use-it cards with it), without asking the checker. This is left as is because it is so unlikely.
