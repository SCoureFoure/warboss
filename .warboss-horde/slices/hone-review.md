# Slice: hone-review

A read-only evidence report, a decision log and a results comparison for the hone skill. All forks `intent`.

CREATE `plugins/warboss-horde/scripts/hone-review.mjs`. EDIT `plugins/warboss-horde/scripts/hone-batch.mjs`,
`plugins/warboss-horde/hooks/bash-gate.mjs`, `plugins/warboss-horde/.claude-plugin/plugin.json`. Touch nothing else.
Node built-ins only, ESM, same style as `hone-batch.mjs`. Errors: stderr `hone-review: <message>`, exit 1. Unknown
subcommand, unknown flag, stray argument or a flag without a value is an error. `--json` is a flag without a value.

## review --root <dir> [--since <ISO>] [--log <file>] [--json]

- `--root` required and must be an existing directory. Use `discoverHordes(root)` from `./discover.mjs` (gives `project`, `hordeDir`).
- `--log` default: `path.join(DEFAULT_PLUGIN_ROOT, 'hone', 'decisions.jsonl')` (`DEFAULT_PLUGIN_ROOT` from `./run-stamp.mjs`). Missing file = no decisions.
- `since`: `--since` (must parse as a date, else error; normalized with `toISOString()`), else the newest `reviewed` in the log (NOT the last line,
  NOT `ts`), else null = everything. Keep items whose `ts` is strictly later. Compare with `Date.parse`.
- Per project read `verdicts.jsonl` and `runs.jsonl`; skip missing files and malformed lines. Skip rows without a parsable `ts`.
- Verdicts: last row per `agent_id` wins, THEN apply `since` to that row. Rows without `agent_id` are ignored.
- JSON object, exactly these keys:
  - `since` (string or null), `reviewed` (ISO time taken before any file is read),
  - `projects`: sorted names of projects with at least one verdict, closed run or defect in the window,
  - `runs_closed`: `end` events in the window,
  - `first_try`: `{ green, judged }` over verdicts with `round === 1` and verdict green or red,
  - `reds`: `{ total, without_note, by_cause }`; `by_cause` counts per cause, key `none` when absent; every round counts,
  - `notes`: reds that have a non-blank string note, `{ ts, project, slice, cause, note }` (`slice`, `cause` null when absent), sorted by cause, then ts,
  - `defects`: `defect` events, `{ ts, project, task, what }`; `task` comes from the `start` event with the same `run_id` (null when absent), sorted by ts,
  - `decisions`: all decisions of the log in file order, whatever `since` is.
- Text output: one line each for the window (`since <x or the beginning>, reviewed <iso>`), the totals (closed runs, first tries `g/j (p%)`,
  failed tries by cause, `without a note: <n>`); then the notes grouped by cause, the defects, and the decisions (`<date> <decision>: <change> (<why>)`).

## decide '<json>' [--log <file>]

Payload keys `reviewed` (string that parses as a date), `change`, `why` (non-blank strings), `decision` (`kept|rejected|deferred|nothing`); all required, other keys
refused. Append `{ ts: <now ISO>, reviewed, change, decision, why }` as one line; create the folder when missing. Print one confirmation line. A refusal writes nothing.

## compare --base <results.json> --new <results.json> [--json]

Both files are written by `hone-batch.mjs score`; only `rows` is used (`task`, `hidden.ok`, `false_green`, `minutes`, `usd.total`, `escalations`, `first_try`).
Unreadable file or no `rows` array: error. Jobs in both files are compared, sorted by name; the rest go to `skipped` (sorted). No shared job: error.

Per job `{ task, base, new, quality, time, cost }`. `base` and `new`: `{ runs, passed, false_greens, first_try_rate, escalations_per_run, median_minutes, usd_per_run }`
(rates and means over known values, null when none).
- `quality`: `worse` when the pass RATE is lower or the false-green RATE is higher; else `better` when the pass rate is higher or the false-green rate lower; else `same`.
- `time` over `minutes`, `cost` over `usd.total`, each alone: `unknown` when any value on either side is missing or null; `better` when max(new) < min(base);
  `worse` when min(new) > max(base); else `unclear`.

`suggestion` and `reason` (one sentence), first match over all jobs:
1. any quality `worse` -> `reject`
2. any time `worse` -> `owner` when some quality is `better`, else `reject`
3. any time or cost `unknown` -> `owner`
4. any quality `better` -> `owner` (a few runs cannot prove a quality gain)
5. any cost `worse` -> `owner` when some time is `better`, else `reject`
6. any time or cost `better` -> `keep`
7. else `reject` (no clear gain)

JSON: `{ tasks, skipped, suggestion, reason }`. Text: per job one line per measure with base, new and its word, quality first, then time (with flagged choices per
run and first tries), then cost; then `skipped: ...` when any; then `suggestion: <word> - <reason>`.

## Other files

- `hone-batch.mjs` `prepare`: also keep `skills/hone/` and `scripts/hone-review.mjs` out of the snapshot (a run must not learn that it is a test). Same place and way as the existing removal of `hone-batch.mjs`.
- `bash-gate.mjs`: add `hone-review` to the exempt script names in all three places of `CONTROL_PLANE` and in the comment above it: its output IS the evidence the main session decides on.
- `plugin.json`: version `0.9.0`.
