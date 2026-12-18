# Review: the day's goal, the review limit and the streak (2026-12-12)

**Family's request:** there is a target of new words a day, so the pomodoros of a day should at least finish
all its planned reviews and new words. Before, the time decided: one pomodoro could be all reviews, with no
room for new words, and the day still counted for the streak.

**Decided with the family**
- Keep the rule that a day with many reviews gets no new words, and make its limit (60) a setting.
- Finished pomodoros always stay saved, but a day counts for the streak only when its whole goal is done.

**Found while planning:** the old limit looked only at the reviews still waiting. On a day with 70 reviews, new
words came back after the first pomodoro. The limit now looks at the whole day.

**Design**
- `dayGoal` in `src/lib/session.ts` (pure): every review due plus the day's new words, whatever the time.
  `planSession` fills a pomodoro from it; the forecast plays it whole, so it no longer depends on the pomodoro
  length (the same garden gave 19 days with 10-minute pomodoros and 5 with 25).
- `checkGoal` in `src/lib/db.ts` records a day in `kv` (`goalDays`) once nothing is left. Recorded days stay.
  Days before `since` (the day after the update) keep the old rule, so no streak was lost.
- `useStreak` in `src/ui.tsx` is the one place the screens read the streak from.

**Tests:** `tests/goal.test.ts`, plus cases in the session, forecast, Use it and pomodoro tests, written first and
seen to fail. They include a whole day worked through in several pomodoros, several checks at the same moment, a
garden of 4,000 words, and damaged backups.

**Third-party review.** A subagent (Opus) that knew the requirements, not the design, reported 15 findings. Each
was checked before anything was changed; those in the planner and storage were first reproduced in failing tests.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | High: with only Use-it cards left and the sentence checker unreachable, practice had nothing to show and the day could never count. | Real. The device now remembers for the day that the checker did not answer (`noteChecker`), every plan reads that, and the goal is checked there too. |
| 2 | If the first goal looked at was an older pomodoro's, the new streak rule began on the day of the update. | Real. It begins the day after the real date. |
| 3 | A pomodoro saved on a later day forgot that the checker had been down. | Real. Fixed by the same note, which is kept with its date. |
| 4 | With the checker down, its cards no longer counted toward the review limit, so new words appeared on a heavy day. | Real. They still count. |
| 5 | The last screen said the goal was done, and Today said a review was left. | Real. Both read the same plan; Today says how many sentences wait. Its "Needs water" list comes from the goal too. |
| 6 | After a night, the app could show yesterday for up to a minute. | Real. The date is refreshed as soon as the app is on screen again. |
| 7 | A goal that became done outside practice (a paused word, a change from Notion) was not recorded until the next screen change. | Real. The app follows the goal and records it at once. |
| 8 | Answering the day's last card and closing the app before **Next** lost the whole pomodoro the next day. | Real. With nothing left of the goal it is saved, not dropped. |
| 9 | "All done for today" flashed while Today was loading. | Real, older than this change. Today waits for its plan. |
| 10 | After midnight the last screen talked about the old day's goal as today's. | Real. The old day is credited, and the text is about the new day. |
| 11 | A garden whose met words are all paused did not count as "nothing planned". | Real. It counts. |
| 12 | Removing a word also removes its reviews, which can bring a heavy day back under the limit. | Real, left as it is: rare, and a parent's action. Noted in the README. |
| 13 | README: two statements were untrue because of 1 to 3, and the table did not name its period. | Fixed. |
| 14 | Missing tests for these cases. | Added for the planner and storage. The project has no screen tests; 1, 5, 6 and 7 were checked in the browser. |
| 15 | Speed with 1,000 to 2,000 words: forecast about 3 seconds on a Mac (in the background), Today's counts 150 ms. | Left as it is: 300 words take about 1 second. Worth another look if the garden gets that big. |

**Checked in the browser** (test copy at iPad and phone size, its data restored afterwards): a goal of two
pomodoros from start to finish, with a break and a reload; the streak at each step; the app left open into the
next day; the review limit slider; only sentences left with the checker down; pausing the last due word.

**Not checked:** a real iPad, a working sentence checker, a real Notion sync.

**Known limits:** the streak and the review limit are kept on each device. On a second device the same day, the
goal does not know which words were answered on the first, so on a heavy day it could still offer new words. A
day with nothing planned on which the app is not opened breaks the streak.
