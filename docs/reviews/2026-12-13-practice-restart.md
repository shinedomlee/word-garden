# Review: the page reloading in the middle of practice (2026-12-13)

**Report:** while Chris practised, with no touch from him, the page went all blank and then came back as the
index page. This happened more than once. He could continue the pomodoro from Today.

**What was found**
- That is a full page reload. The app's own code reloads the page in one place only (a new version of the app),
  and that waits while practice is open; the wiring was checked in the plugin's code (`onNeedReload` runs on
  `activated`, and the app's guard defers it). No form, key or link in the practice screen can reload or leave it.
- Practice has no address of its own: the URL stays `#today`. After any reload the app starts on Today, where
  the open pomodoro shows "Continue your pomodoro". That is why he could continue.
- The trigger itself cannot be seen from here. It is most likely the browser or iPadOS reloading the page (memory,
  background, crash); a new version of the app and an uncaught error are the other candidates. No memory leak
  was found in practice (sounds are reused, object URLs are released); no heavy animations.

**Decision:** two things, because the cause cannot be proven from the code. (1) After an unexpected reload with a
card on screen, go straight back to practice. (2) Write down why the page restarted and show the last week in
Settings, so the cause can be told apart over the next days.

**Design.** `src/lib/restart.ts` (pure, tested) keeps notes in `sessionStorage`: a beat every 5 seconds while a
card is on screen, the last cause that could reload the page (new version / uncaught error), and the times it was
taken back into practice. `main.tsx` reads them once at start. The restarts are kept in `kv` (`restarts`, the
last 20) and `Settings` shows a line only when there were some in the last 7 days.

**Tests:** `tests/restart.test.ts` (34), written first and seen to fail.

**Third-party review.** A subagent (Opus) that knew the requirements, not the design, reported 6 findings. Each
was checked against the code before anything was changed.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | High: after the pomodoro's time was up, going back into practice started a new pomodoro: the old one was saved without a word and Chris landed in an empty one with the clock at 0. Same after midnight. | Real, reproduced by the reviewer's test and read in `settlePomodoro` / `startPomodoro`. The app now asks first (`canReturnToPractice`, which saves nothing). A pomodoro whose time is up, or from another day, is left to Today, which saves or drops it and says so. Tested, and checked in the browser. |
| 2 | Medium: after going back, the note that practice is on screen stayed until a card was shown. If none was (nothing to practise, or a stop), a reload in the next two minutes pulled him from Today into practice. | Real. The start now uses the note up and writes nothing back. Only a card on screen writes it; the last screen, a stop and any way out of practice end it. |
| 3 | Medium: the loop guard (60 seconds) missed a page that dies every 90 seconds, which would send him back for ever. | Real. It is now a count: at most 5 returns in 10 minutes, then Today. Tested with returns 20, 60 and 90 seconds apart. |
| 4 | Medium: an error that crashes the screen unmounts everything; that ended the note, so the next start recorded nothing, and the "error" cause could not be reached. | Real (from React's behaviour). The note is no longer ended by an unmount, only by an exit the app makes itself (App, the last screen, a stop). A crash followed by a reload within two minutes is now recorded with the error text. A crash that leaves the page white and is never reloaded is still not recorded: that needs an error screen, which is not part of this change. |
| 5 | Medium: the app's own reload for a new version could not be recorded, because it happens after practice has ended. | Real, and by design: a reload after practice is not a restart during practice. The "new version" cause now shows only if the guard ever fails during practice. Said so in the tests. |
| 6 | Low: any unrelated uncaught error within two minutes before a reload is named as the cause; `e.message` may be missing; a duplicated tab copies `sessionStorage`; StrictMode runs effects twice in development. | The missing message is handled (tested). The others are accepted: the text of the error is shown so the parent can judge it; a duplicate tab is the older "two windows" case, which the pomodoro already refuses; StrictMode only affects development. |

**Checked in the browser** (test copy, data restored afterwards): a reload with a card on screen goes back to the
same pomodoro with its answers; a second reload straight after also goes back (the count allows it); leaving with
the X and reloading lands on Today; a pomodoro whose time is up is saved on Today with its message and no new one
is started; an error event is named as the cause; Settings shows the line.

**Not checked:** a real iPad, and whether this is what is happening on Chris's iPad. The Settings line will say
what the restarts were over the next days: if there are none, Chris is not seeing a page reload.
