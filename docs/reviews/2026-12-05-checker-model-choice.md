# Review: choosing the sentence checker's model (2026-12-05)

**Family's request:** the checker (`gemini-4-hydrogen`) often fails with "503 service unavailable",
probably because the model is busy. Add a model selector in Settings that lists the models of the keys
that are set (a Gemini key gives the Gemini family). Gemini 3.8 Flash may be better for heavier use.

**What was checked first:**
- The app's server answers 503 for **every** failed check: busy model, rate limit (429), wrong key,
  timeout, blocked answer. A 503 seen in the app therefore does not show that the model was busy. The
  server log (`npx wrangler pages deployment tail`) shows the AI's own answer.
- Google's pages (2026-12-05): `gemini-3.8-flash`, `gemini-3.5-flash-lite` and `gemini-4-hydrogen` are
  current and accept thinking level LOW. Price per million tokens (input / output): 3.8 Flash $0.75 /
  $3.75 until 2026-12-31, then $1.50 / $7.50; 3.5 Flash-Lite $0.30 / $2.50; 4 Hydrogen $1.50 / $7.50.
  Nothing states which model is less busy.

**Change:**
- `server/checkModels.ts`: the list of models offered. The first of each AI is its default; the Gemini
  default is now 3.8 Flash. Replaces `GEMINI_MODEL` and `CHECK_MODEL`.
- `GET /api/check-sentence` lists the models of the keys that are set; `provider` stays for older copies
  of the app.
- `POST /api/check-sentence` takes `model`. Only a listed model of a set key is ever called; anything
  else uses the default and logs one warning without the device's string.
- Settings → *AI model for Use it*, stored per device (`checkerModel`, empty = default). The status line
  names the model. Practice sends the choice with each check.
- Failure logs name the model and Google's reason.

**Checks in the browser** (test copy at 127.0.0.1:5180, server answers stubbed in the page; no AI calls):
- Settings listed the three Gemini models with 3.8 Flash selected, and the status line named it.
- Choosing Flash-Lite changed the status line and was still chosen later.
- A sentence checked in practice was sent with `"model": "gemini-3.5-flash-lite"`.
- The dropdown cut off the longest name; widened.

**Not verified:** no real call was made to any model, so the first real check on each model is its
first proof.

**Third-party review.** A subagent read the code against the requirements and found no blocking bugs.
Confirmed: models follow the keys; 3.8 Flash is the default; only listed models can be called; a stale
choice falls back; the model name never reaches the AI as data; old and new copies of app and server
work together; the request settings suit every offered model.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | A saved choice that is no longer offered stays saved: the dropdown already shows the default, and each check logs a warning. | Kept. It can happen only after a model is removed from the list; it is one line per check and says exactly what happened. Choosing another model and then the default clears it. |
| 2 | Only Gemini's status number was logged, so a 400, 403 or 429 could not be diagnosed. | Fixed: Google's status and reason are logged, one line, 200 characters at most. Some of Google's messages quote the key, so the key is removed before the line is cut. Tested. |
| 3 | README did not list 404 (retired model). | Fixed. |
| 4 | "cheapest" is wrong when both keys are set, if Claude Haiku costs less. | Reworded to "cheapest Gemini". |
| 5 | Restoring a backup replaces the device's model choice. | Kept: restore replaces settings, apart from Use it on/off. "Set on each device" means it is not synced. |
| 6 | Test gaps: no warning without a choice; the Claude request for both models; the Settings dropdown. | The first two added. The dropdown has no test setup (no DOM tests in this project) and was checked in the browser. |
| 7 | An outage logs about one warning per sentence. | Fine: practice stops asking after one failure. |

**Not done (possible next step):** trying another model automatically when one is busy, so one 503 does
not put off the rest of the day's sentence cards.
