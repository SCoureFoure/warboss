# Slice: red-notes

A red verdict must say why. All forks `intent`.

EDIT ONLY these three files:

1. `plugins/warboss-horde/scripts/ledger.mjs`, `cmdAnnotate`: after the existing payload checks and before anything is written:
   when `rec.verdict === 'red'` and `rec.note` is not a string or is blank after `trim()`, `die` with
   `a red verdict needs payload.note: one line, what was expected, what happened, what would have prevented it`.
   Green and verdict-less payloads are unchanged. In the header comment, add `note` to the payload field list
   (required on red).
2. `plugins/warboss-horde/skills/delegate/SKILL.md`, the paragraph after the annotate example in Step 5. Replace
   ``On red set `"verdict":"red"` and a `cause` (the four in Step 6).`` with
   ``On red set `"verdict":"red"`, a `cause` (the four in Step 6) and a `note`: one line with what was expected, what happened, and what would have prevented it. Sessions are deleted; the note is all that stays.``
   Change nothing else in that file.
3. `plugins/warboss-horde/.claude-plugin/plugin.json`: version `0.8.0` -> `0.8.1`.

Keep each file's line endings.
