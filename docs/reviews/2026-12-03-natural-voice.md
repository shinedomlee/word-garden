# Review: the natural voice (2026-12-03)

**Family's request:** Chris said the voice that says the words is "a bit lame". Use Google's
Text-to-Speech, and if it fails (for example at the end of the free allowance), fall back to the voices
the app used before.

**What the app used before:**
- Words: the Free Dictionary API's recording (volunteer recordings from Wiktionary, of uneven quality) when
  there is one in the chosen accent. Otherwise the iPad's own voice (Web Speech), which Safari often
  limits to its basic voices.
- Phrases and example sentences: always the iPad's own voice.

**One correction to the request:** Google does not stop at the free allowance. It charges for every
character past 1,000,000 a month (about $30 per million). So the server counts the characters it sends
and stops at 900,000. After that, the app falls back to its old voices until the next month.

**Change:**
- **Server** (`server/speech.ts`, routes in `server/api.ts`):
  - `GET /api/speech/audio?lang=…&text=…` returns an MP3 from Google Cloud Text-to-Speech (Chirp 3 HD
    voice "Kore", `en-US` or `en-GB`).
  - Each text is made once and kept in the `SPEECH` KV store for every device.
  - The month's characters are counted before Google is asked, by Google's billing month (Pacific
    time). If the count cannot be saved, no sound is made.
  - Counts are made one at a time in a server instance. KV allows one write a second to a key, so a
    refused save of the count is tried again a second later.
  - Google gets 4 s, so the reply comes before the app stops waiting (6 s).
  - Replies: 429 at the limit and 503 when Google fails. Either way the app uses its old voices.
  - `GET /api/speech` gives the status and the month's count.
  - Requirements: `GOOGLE_TTS_API_KEY`, the `SPEECH` store, a signed-in account in `ALLOWED_EMAILS`, and
    the app's header. These are the same rules as the sentence checker; `allowedAccount` is shared.
- **App** (`src/lib/audio.ts`):
  - The sources, best first:
    - A word: the natural voice, then the dictionary recording in the accent, then the device voice.
    - A phrase or sentence: the natural voice, then the device voice.
  - After a failed sound the natural voice rests 5 minutes from the server, so the next words play at
    once. Sounds already kept on the device still play during the rest.
  - One sound at a time: a new sound stops the one before. A sound that arrives after a newer one was
    asked for, or after the card changed or practice ended (`stopSounds`), is not played, and does not
    fall back either.
  - A tap unlocks the audio element and the device voice before the wait for the server, because on
    iPad a sound that starts after a network wait may no longer count as the tap.
  - The service worker keeps each sound (`speech-audio`, CacheFirst), so sounds already played also play
    offline.
  - Settings → Voice says whether the natural voice is on, with the month's count. The Add words editor
    shows a "Natural voice" chip.
  - The accent sample in Settings now plays in the newly chosen accent. Before, it played in the old one.
  - Device voice: one speed for words and sentences (0.92). "Slowly" is now 0.6, up from 0.55, which
    sounded drawn out.
- **Setup and docs:** README section "Natural voice", `.dev.vars.example`, and a commented `SPEECH` block
  in `wrangler.toml`.

**Checks in the browser** (test copy at 127.0.0.1:5180, server answers stubbed in the page; no calls to
Google):
- Settings:
  - With the server unreachable: "The Word Garden server can't be reached right now, so words play with
    recordings and this device's own voice."
  - With the voice on: "Natural voice (Google) is on. … 12,345 of 900,000 free characters used this
    month."
- Switching to British English asked for `lang=en-GB&text=colour`, with the app's header, and played it.
- The Add words editor showed "Natural voice".
- With the server answering "limit":
  - The first tap asked once, then played the dictionary recording of "went".
  - The second tap did not ask again and played the recording.
- A slow sound A followed by a sentence B: only B played, and A did not fall back to the device voice.
- After the review fixes:
  - A tap on the word's play button unlocked the sound first, asked the server, and played the sound
    when it arrived 2 s later.
  - A sound stopped with `stopSounds()` while it was loading did not play later.
  - The wiring in practice (stop when the card changes) could not be run: the test copy had no cards due.

**Tests:** `tests/speech.test.ts` (33; 199 in all):
- The Google request and the key in a header.
- Making a sound once, and counting.
- The limit, the new month, and Google failing.
- The count failing to save (no call to Google) and the sound failing to save.
- Concurrent requests against the limit.
- The routes: auth, CSRF, bad input and the 429/503 answers.
- Tidying spaces and the address.
- The rest after a failure, offline, and too-long texts.
- The order of sources.
- Sequencing, including a late sound and stopping when the card changes.
- The Settings text.
- From the review:
  - The Pacific month.
  - A retried count save.
  - A store that cannot be read.
  - Kept sounds during the rest.
  - The Google time limit.
  - The speed of decoding a 100 KB sound.

**Third-party review.** A subagent read the code against the requirements. It confirmed these work as
intended:
- Counting before Google is asked, failures counted, no call when the count cannot be saved, and 429 at
  the limit.
- The account and header checks on both routes; an account that is not allowed never reaches the store
  or Google.
- The key only in a header, never logged.
- `private` caching, and the service worker keeping only real sounds.
- The fallback order.
- Object URLs released.
- The Google request, and the KV block for Pages.

Its findings:

| # | Finding | Kind | Resolution |
|---|---------|------|------------|
| 1 | Only a newer sound stopped a sound still loading. A word tapped on a choice card, still on its way when Chris taps Next, played over the next card if that card plays nothing itself. | Bug | `stopSounds()` drops the sound and silences the old one. Session calls it when the card changes and when practice ends, before the next card's own sound. Tested; checked in the browser outside practice. |
| 2 | During the 5-minute rest, sounds already kept on the device were skipped, so kept words flipped to the old voices (offline, or at the limit). | Bug | During the rest the app reads kept sounds from Cache Storage and skips only the server. Tested. |
| 3 | KV refuses a second write to a key within a second (429). A word and then its sentence, both new, made the second sound fail and the voice rest for 5 minutes. | Risk (likely) | Also found in our own check of the KV limits. The count save is tried again after 1.1 s. Tested. An atomic store (D1, Durable Object) was not adopted: it is one more setup step, and real use is about 5% of the cap. |
| 4 | KV is not an exact counter (a read can be a little old, and the queue works within one server only), so "the count never falls short of Google's" was too strong. | Risk | The wording is fixed, and the 100,000 margin is explained in the code and the README. The README now advises a Google Cloud budget alert as a second guard. |
| 5 | On iPad, a sound that starts after a network wait may no longer count as the tap, so the first sound on Add words or the Settings sample could be blocked. Before this change, it played inside the tap. | Risk | A tap now unlocks the audio element and the device voice first, as Start practice does (only during a tap, using `navigator.userActivation`). Checked in the browser; not tried on an iPad here. |
| 6 | The count used UTC months, but Google bills by Pacific-time months. The free characters may be shared across the billing account. | Risk | The count now uses Pacific months (tested for winter and summer). The README says the characters may be shared. |
| 7 | Google's 5 s, plus KV calls and the second try at the count, could pass the app's 6 s wait. The app would then rest, and the sound might be made twice. | Risk | Google now gets 4 s. Saving the sound after replying (`waitUntil`) was not adopted: little gain for the extra wiring. |
| 8 | The checker's better version of Chris's sentence travels in the request address, which the live server log shows. | Privacy (nit) | Kept, because the family asked for the natural voice for sentences. The README says so. |
| 9 | The voice repeated the cookie code's base64 decoding, with a callback per character. | Nit | A shared `fromBase64` with a plain loop serves both. A test checks that a 100 KB sound decodes in under 10 ms. |
| 10 | Design: the one-at-a-time queue covers one server only; the player ignores the known status; the status fetch repeats the checker's. | Nit | Kept. The queue is exact within one server, and the margin covers the rest. An account that is not allowed costs one quick refusal every 5 minutes. The two status fetches read different answers. |
| 11 | Test gaps: stopping on card change, kept sounds during the rest, store failures, Google's time limit, decoding speed. | Tests | Added. When the store cannot be read, the status route still answers 500, and Settings says the server can't be reached. That is close enough, so it is kept. |
| 12 | Docs: "each text is counted only once" was not exact; the README did not mention KV's 1,000 writes a day (2 per new sound); Settings says "on" just below the limit; the chip ignores the device's rest. | Docs | The README is fixed for the first two. Settings shows the count, so being near the limit is visible. The chip follows the server's status (kept). |

**Not covered by tests:**
- The playing glue (audio element, device voice, the unlock on a tap) and the Session wiring. These
  were checked in the browser instead.
- A real call to Google: no call was made with the family's key. The first real sound confirms the key
  and the voice name, and a failure there falls back to the old voices, with the reason in the server log.
