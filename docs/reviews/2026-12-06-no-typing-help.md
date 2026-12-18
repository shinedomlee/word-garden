# Review: no typing help in practice fields (2026-12-06)

**Family's request:** turn off Auto-Correction, Predictive Text, Check Spelling and Auto-Capitalization
on Chris's input fields in review cards, as far as possible, while Chris is typing (not only after
submitting).

**What was there before:** the spelling and missing-word fields asked for no auto-correct. The Use it box
still had auto-correct and auto-capitals. The sentence on a new word had no setting at all.

**Change:**
- `NO_TYPING_HELP` in `src/ui.tsx`: `autocomplete`, `autocorrect`, `autocapitalize` off, `spellcheck`
  and `writingsuggestions` false.
- Used on all four fields Chris types in during practice: the sentence on a new word, Hear it / Recall it,
  Use it, and the missing word. Parent-facing fields (Add words, Settings, search) are unchanged.
- README: how to turn the same four things off in the iPad's Settings.

**What a web page cannot promise:** these are requests to Safari. We found nothing documented that hides
the iPad's suggestion bar or turns off Writing Tools. Not yet tried on an iPad. The iPad's Keyboard
switches are the sure way.

**Checks:** type check, 214 tests and the build passed. In the browser (test copy at 127.0.0.1:5180) the
rendered page had the settings on all four fields. Test cards were added for this and the test copy's data
was put back afterwards.

**Third-party review.** A subagent checked the change against the request, Safari's documentation and the
code. It found nothing that must be fixed: all practice fields are covered, no attribute is wrong or
missing, and grading and the sentence check ignore capital letters.

| # | Finding | Resolution |
|---|---------|------------|
| 1 | The README did not mention Writing Tools (iPads with Apple Intelligence). | Added one sentence. The reviewer's suggested Settings path was not checked, so it is not given. |
| 2 | No test fails if a new field misses the setting. | Not added: the project has no screen tests, and a test that matches source text would break easily. New practice fields should use `NO_TYPING_HELP`. |
| 3 | The sentence on a new word may now be saved starting with a small letter. | Expected: it is what Chris typed. |
