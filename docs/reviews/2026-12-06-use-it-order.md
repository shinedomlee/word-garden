# Review: where Use it falls in the day (2026-12-06)

**Family's request:** too many Use it cards come one after another. When picking the day's reviews, a word
has four ways to be reviewed, and Use it should have a bit lower priority. Within the day's batch, mix the
order a bit.

**Cause (checked in the code):** a card never asked has no memory, so its recall is 0 and the planner
sorted it as the most forgotten card. Every first Use-it card therefore jumped to the front of the batch
together. It also won against the word's other due cards, and words met on the same day reached their
first sentence on the same day. Each sentence counts as a minute of the session against 20 seconds for
other cards, so they could also crowd out words Chris was really forgetting.

**Change** (`src/lib/session.ts`):
- A first sentence (a Use-it card never asked) counts as on time (the target recall), not as forgotten.
  It comes after cards that are slipping, and it is a word's last choice among the directions due that
  day (also on an exact tie). A sentence already asked and now slipping keeps its normal place.
- `spreadUseCards` spreads the day's Use-it cards evenly among the other reviews, each group keeping its
  order. A sentence is never first when anything else is there, and with enough other cards no two are
  side by side. New-word Meet and check steps only add more space between them.
- README (Practice and Use it rows) updated.

**Tests:** `tests/useIt.test.ts` (10 new; 224 in all): last choice, only choice, tie, still picked when
slipping, the time limit, spreading in a plan, a whole day with new words, and `spreadUseCards` alone
(including that it returns a copy). The tests use recall 0 for cards never asked, as the real code does.
Written first; four failed for the right reason, then the planner was changed. One old test also failed at
first: `spreadUseCards` handed back the planner's own list, which the planner then emptied. It now returns a
copy.

**Third-party review.** A subagent found no correctness bug and confirmed the spreading, ties, copying,
the time limit and the forecast.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | When practice stays behind (more slipping cards than the time allows), first sentences wait as long as that lasts. | Kept: it is the intent of "lower priority", and they come as soon as there is room. A rule that raises their standing with each overdue day would add a tuning number; it can be added if sentences are seen to wait too long. Said in the README. |
| 2 | A newly met word now gets its first sentence later (about 3 to 7 days after meeting, once its other directions have been asked), not soon after. The mastery forecast shows Use-it mastery arriving later. | Expected result of the request. README says "due from the day after, asked once the other directions have had their turn". |
| 3 | README said every Use-it card is a word's last choice. | Fixed: it is the first sentence only. |
| 4 | A retry of a sentence can land next to another sentence (`insertRetry`). | Not changed: it was so before, and retries are rare. |
| 5 | No test combined the time limit, spreading and new words. | Added. |

**Not checked:** how it feels to Chris on the iPad; no real session was run with the new order.
