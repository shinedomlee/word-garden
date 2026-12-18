# Review: mastery forecast (2026-12-02)

**Family's question:** how many days until Chris masters every word in the garden, with the current plan (new words per day, minutes per day)? Is it something that can be worked out?

**Answer:** not exactly. It depends on answers Chris has not given yet, and the scheduler adds small random changes to due dates. It can be estimated. A first look outside the app showed that the whole garden is rarely Mastered at the same time: at the 90% target, about one review in ten is missed, and a miss sends a Mastered word back.

**Change:** a forecast from the real card states on the device.

- **Today**, under the Garden card: the share of words expected to be Mastered after 1, 3, 6 and 12 months, and when every word will have been met.
- **Garden**, in each word's detail: "Likely Mastered in about N months".
- **How it is worked out** (`src/lib/forecast.ts`, pure and tested):
  - The coming year is played forward 11 times with the app's own `planSession` and FSRS scheduler: new-word limit, session length, backlog limit, one direction per word per day, today's practice so far.
  - It assumes Chris practices every day and is right as often as the scheduler predicts. A card's first answer counts as right 85% of the time.
  - It reports the middle outcome. The randomness is seeded, so the same garden gives the same forecast.
- **Shared helpers:** to stop the replay drifting from real practice, two steps are shared with the app: `applyReview` (`fsrs.ts`, used by `recordAnswer`) and `meetingDue` (`session.ts`, used by `introduceWord`).
- **Where it runs:** a Web Worker (`forecast.worker.ts`), one at a time (`src/useForecast.ts`). It is shared by Today and Garden, and worked out again when the day, the settings or any word or card changes.

**Typical numbers** (100 new words, 8 a day, 15 minutes):
- Every word met in about 25 days.
- About 9% Mastered after 3 months, 43% after 6 months and 80% after a year.
- A typical word is Mastered in about 5 months.
- Timing: 300 words take about 2 s in Node, and 600 words about 3–4 s.

A third-party reviewer (subagent) confirmed that `applyReview` and `meetingDue` behave exactly like the code they replaced. It also confirmed that turned-off directions, paused words and dates stored as text are handled, and that the key does not change as the clock moves. Findings:

| # | Finding | Kind | Resolution |
|---|---------|------|------------|
| 1 | An error inside the worker's async handler never reached `onerror`, so the page showed "Working out the forecast…" for ever. | Bug | The worker answers through `forecastOrNull`, which turns any error into null. `onmessageerror` is handled. A step whose card is missing is skipped instead of failing. Both are tested. |
| 2 | Words still to be met in today's practice gave "Every word has been met"; a word due to be Mastered today gave "Likely Mastered in a few minutes". | Bug | The forecast now reports how many words are unmet. The texts say "Every word is met in today's practice." and "Likely Mastered in today's practice". Tested. |
| 3 | While today's answers were loading, the forecast started with an empty "done today", then restarted. Switching Today → Garden threw the shared answer away. | Wasted work | `useDoneToday` returns undefined while loading and the forecast waits for it. The key sorts word ids and sums whole seconds, so the order of words and cards does not matter. Tested. In the browser, switching screens started no second worker. |
| 4 | Days were stepped by 24 hours, so a daylight-saving change skipped or repeated a calendar day. | Bug | Days are stepped with `addDays` (calendar days). |
| 5 | Every change blanked the block to "Working out…" and read the whole block out again (`aria-live`); a burst of sync changes started and stopped one worker per change. | UX / accessibility | The last forecast stays on screen while the new one is worked out. Work starts after changes settle for 0.5 s (at once when the answer is already known). `aria-live` is removed. |
| 6 | Words met today were counted only among active words; the real plan counts all words. | Fidelity | Counted over all words, like `buildTodayPlan`. Tested. |
| 7 | With 12 plays, the lower of the two middle values made days early and shares low. | Statistics | 11 plays: one true middle. |
| 8 | "Mastered in…" read as if the share were only new masteries; "one slip sends a Mastered word back to Sprout" overstated it (a very strong word falls to Growing). | Text | "Forecast: words Mastered after…", with one label per figure ("43% of words Mastered after 6 months"), and "a slip can send a Mastered word back a stage or more". |
| 9 | The worker and its cache could not be tested (`new Worker` written in). | Test gap | `forecastRunner(spawn)` takes the worker as a parameter. Tested: shares one answer, stops the old work for a changed garden, asks again after a failure. |
| 10 | Whole word objects are copied to the worker. | Performance | Kept: about 10 ms for a large garden, well under the forecast itself. |

**Not covered by tests:** a daylight-saving date (the day step now uses the same `addDays` as the rest of the app), and the speed on a real iPad (6 s budget for 300 words in Node, about 2 s measured).

**Checked in the browser (test copy, 127.0.0.1):**
- The Today block shows the four shares and the met line, with no page overflow at 375 px.
- The Garden detail shows "Likely Mastered in about 8 months".
- One worker per page load; going to Garden and back reused it.
