# Slice: run-scorecard

Add owner-reported defects and a three-group scorecard to the run board.

Fork tags: aggregate definitions (clean green rate, round-1 first tries, median minutes) = `fiat`, surfaced to the owner by the WARBOSS. All others `intent`. No open questions for you.

## File

EDIT ONLY `plugins/warboss-horde/scripts/ledger.mjs`, the "Run ledger" section from `runsPath` to the end, plus the header comment. Do not change any other command. Never combine the three groups into one score.

## 1. `run defect '<json>'`

New `cmdRunDefect(args)`, dispatched as `sub === 'defect'`; add `defect` to the `run <start|end|status>` usage string.

Payload `{ "run_id": "<id>" | "latest", "what": "<text>" }`, parsed with the existing `parsePayload(args._[2], 'run defect')`.

- `what` not a non-empty string → `die`.
- `run_id` not a non-empty string → `die`.
- `run_id === 'latest'` → among runs with `outcome === 'green'`, the one with the greatest `ended` (string compare). None → `die`.
- otherwise the run with that exact id. Not found → `die`.
- the run found is open (`ended === null`) or its outcome is not `green` → `die` (message says only a closed green run can have an escaped defect).
- success: append `{ event: 'defect', run_id, ts: <now ISO>, what }` to the runs file the same way `cmdRunEnd` appends; print `defect logged: <run_id> (<task>)`.

Another run being open is fine and must not be touched.

## 2. loadRuns

Every run gets `defects: []` at its start event. A `defect` event pushes `{ ts, what }` onto the run with that `run_id`, in file order. A defect for an unknown run_id is ignored. (Today's `else if (e.event === 'end')` stays as is; add a branch.)

## 3. repoBoard, per run

- `doer.first_try: { green, judged }`, after `causes`. Over the run's doer rows whose verdict has `round === 1` (number): `judged` counts green or red, `green` counts green. A verdict with no `round` counts in neither.
- `defects: run.defects` as a top-level key of the run, right after `doer`.

Unattributed rows: `repoBoard` can no longer return a final count, because the cutoff is known only once all repos are read. Return `outside`: an array of the `ts` strings of the rows it counts today. `buildBoard` then computes, for BOTH the single-repo and the `--root` path:

- `cutoff` = the smallest `started` over ALL runs on the board (all repos under `--root`, not per repo)
- `unattributed_rows` = number of `outside` ts with `ts >= cutoff`; `0` when the board has no runs

Example, `--root`: repo a has its first run at 03:00, repo b has its first run at 08:00 and doer rows at 02:00 and 05:00, repo c has no runs and doer rows at 02:00 and 03:00. Cutoff is 03:00. Result: 2 (b's 05:00 and c's 03:00).

## 4. byVersion, per version

Key order: `skill_hash, plugin_version, runs, closed, green, green_rate, clean_green_rate, first_try_rate, defects, escalations_per_run, median_minutes, usd_per_run, usd_split`. Existing fields keep their meaning. New ones, over CLOSED runs of the version only:

- `clean_green_rate` = closed runs with outcome green AND no defects / closed. `null` when closed is 0.
- `first_try_rate` = sum of `first_try.green` / sum of `first_try.judged`. `null` when the sum of judged is 0. (Pool the counts; do not average per-run rates.)
- `defects` = total number of defects, `0` when none. Never null.
- `escalations_per_run` = mean of `escalations` over closed runs where that field is present. A run without the field is left out, not counted as 0. `null` when no run has it.
- `median_minutes` = median of `(Date.parse(ended) - Date.parse(started)) / 60000`. Even count: mean of the middle two. Sort numerically. `null` when closed is 0.
- `usd_split` = `{ orchestrator, doer, ops }`, each the `{ low, high }` mean of that part of `usd` over the SAME runs as `usd_per_run` (closed and `usd.total !== null`), so the three sum to `usd_per_run`. `null` exactly when `usd_per_run` is null.

Example: closed runs A (green, 2 defects, escalations 2, 60 min), B (green, escalations 0, 10 min), C (red, no escalations field, 20 min), and an open run D: closed 3, green_rate 2/3, clean_green_rate 1/3, defects 2, escalations_per_run 1, median_minutes 20.

## 5. Human output (cmdRuns)

Run line: when the run has defects, append `  1 defect` or `  <n> defects` at the end of the line. No defects: line unchanged.

Replace the single line per version with:

```
by skill version
  849e876261cf  v0.7.0  runs 1  closed 1
    quality     green 100%  clean green 100%  first-try 100%  defects 0
    your time   questions/run 1.0  median 3.2min
    efficiency  $/run $1.0752  (orchestrator $1.0545, doers $0.0167, runner+other $0.0041)
```

Percent with 0 decimals, questions and minutes with 1 decimal, money through the existing `fmtUsd({ ...m, unpriced: 0 })`. A null value prints `n/a`; when `usd_split` is null, omit the parenthesis. The `unattributed rows` line stays, with text `unattributed rows since the first run: <n>`.

## 6. Header comment

Add the usage line `//   node ledger.mjs run defect '<json>'       log a defect the owner found in a green run ({"run_id":"<id>|latest","what":"..."})` after `run end`, and change the `runs` description to `per-run board + per-skill-version scorecard`.

Match the existing style: 2-space indent, single quotes, short comments that say why.
