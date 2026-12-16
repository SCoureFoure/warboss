# Slice: hone-run-ledger — `ledger.mjs run start|end|status` and `ledger.mjs runs [--json]`

Fork tags: all decided in `specs/hone-loop.spec.md` (D1–D10, `intent` or `fiat`, already ruled). Do not re-decide.

**The contract is `specs/hone-loop.spec.md`** — read sections *Decisions*, *Interface* and *Acceptance criteria*
(AC1–AC19) in full. This file adds the seams and the implementation notes.

## Touch exactly one file

`plugins/warboss-horde/scripts/ledger.mjs`. Do not edit `cost-core.mjs`, the meters, or tests.

## Seam (another slice provides this module in parallel; code to it, do not create it)

```js
import { versionStamp, DEFAULT_PLUGIN_ROOT } from './run-stamp.mjs';
// versionStamp(root) -> { plugin_version: string|null, skill_hash: string|null }; never throws
```

## Arguments

Extend `parseArgs` with: `--runs <path>`, `--plugin-root <dir>`, `--json` (boolean flag, takes no value).

`runsPath(args)`: `--runs` → `$WARBOSS_RUNS` (non-empty) → `<dirname(ledgerPath(args))>/runs.jsonl`.
Same pattern as `verdictsPath`. Note: tests pass `WARBOSS_RUNS=''` — an empty env value must fall through.

Dispatch: `run` subcommand reads `args._[1]` ∈ `start|end|status`, payload `args._[2]`; `runs` subcommand is the
board. Update the usage line in the final `else die(...)` and the header comment's Usage block.

## `run start '<json>'`

1. Parse payload; must be an object with `task` a non-empty string, else `die` (exit 1).
2. Load events (see *Reading runs.jsonl*). If an open run exists → `die` with a message containing its `run_id`.
3. `versionStamp(args.pluginRoot ? path.resolve(args.pluginRoot) : DEFAULT_PLUGIN_ROOT)`. If either field is
   `null` → `die` naming the missing source.
4. `run_id = 'run-' + <ISO now with '-', ':' and '.' removed, ms dropped, e.g. 20261216T101500Z> + '-' + 4 random hex`
   (`crypto.randomBytes(2).toString('hex')`).
5. Append `{"event":"start","run_id","ts":<ISO now>,"task","plugin_version","skill_hash"}`; `mkdir -p` the dir first.
6. Print `run started: <run_id> (<task>, skill <skill_hash>)`.

Validation happens before any write: a refused command appends nothing.

## `run end '<json>'`

1. Parse payload: object; `outcome` ∈ `green|red|abandoned` required; `escalations` optional, must satisfy
   `Number.isInteger(x) && x >= 0`; `note` optional, must be a string if present. Any violation → `die`.
2. No open run → `die('no open run to end')`.
3. Append `{"event":"end","run_id":<open>,"ts":<ISO now>,"outcome", ...escalations?, ...note?}`
   (conditional spread; never write `undefined` keys).
4. Print `run ended: <run_id> <outcome>`.

## `run status`

Exit 0 always. Open run → print `open run: <run_id> (<task>) since <ts>`. Else print `no open run`.

## Reading runs.jsonl

Missing file = no events. Skip blank and malformed lines. Build runs in start order: a `start` event creates a run;
an `end` event with a matching `run_id` sets `ended`, `outcome`, and copies `escalations` / `note` when present.
Open run = a run with no `end`.

## `runs [--json]`

Inputs: runs (above), ledger, verdicts (`loadVerdicts(verdictsPath(args))`), tiers (`loadTiers`).
A missing or empty ledger is **not** an error here (do not call `loadRows`, which dies): read the file if present.

- **Raw rows**: every parsed object line of the ledger (skip malformed, skip `model` starting with `<` — mirror
  `parseLedgerText`'s filter). Used only for orchestrator snapshots.
- **Deduped rows**: `parseLedgerText(text).rows`. Used for every non-orchestrator row.
- Role: `roleOf(row)` from cost-core — `orchestrator` | `doer` | `runner` | `other`.
- Money: `rowUsd(row, tiers)` returns `{low, high, kind}`. Sum `low` and `high` separately. All money objects in the
  output are `{low, high}` only.

Per run R (window `[started, ended]`, inclusive, ISO string compare; open run → no upper bound):

- `doer.dispatches` = deduped `doer` rows in window. `green` / `red` = those whose verdict (by `agent_id`) has
  `verdict` green / red. `causes` = count by verdict `cause`, red verdicts only, omit absent causes (`{}` when none).
- `usd.doer` = sum over those doer rows. `usd.ops` = sum over deduped `runner` + `other` rows in window.
- `usd.orchestrator` — spec D6, exactly:
  - open run → `null`;
  - keys = distinct `agent_id::model` among raw orchestrator rows with `ts >= started`;
  - no keys → `null`;
  - for each key: `end` = first raw row (in ts order) with `ts >= ended`; if any key has none → `null`;
    `base` = last raw row with `ts < started` (absent → contributes 0);
    contribution = `rowUsd(end) − rowUsd(base)` on `low` and `high` separately;
  - sum the contributions.
- `usd.total` = `null` if `usd.orchestrator` is `null`, else doer + ops + orchestrator (`low` and `high` separately).

`unattributed_rows` = deduped rows with role ≠ `orchestrator` inside no run's window.

`by_version`: group runs by `skill_hash` in first-seen order; `plugin_version` = that of the group's latest run;
`runs` = count; `closed` = runs with an `ended`; `green` = closed runs with `outcome:"green"`;
`green_rate` = `green / closed`, or `null` when `closed === 0`; `usd_per_run` = mean of `usd.total` (`low`, `high`
separately) over closed runs whose `usd.total` is not null, `null` when there are none.

Each output run object carries: `run_id, task, plugin_version, skill_hash, started, ended (null if open),
outcome (null if open)`, plus `escalations` / `note` only when present, then `doer`, `usd`.

`--json` → `process.stdout.write(JSON.stringify(board, null, 2) + '\n')`, exit 0.

Human board (no `--json`): no runs → print `no runs recorded`, exit 0. Otherwise one line per run:
`run_id`, task, first 8 chars of skill_hash, outcome or `open`, duration in minutes (closed only), dispatches,
`g/r`, total via `fmtUsd` or `pending`. Then a `by skill version` block (hash, plugin_version, runs, closed,
green_rate as %, usd_per_run or `n/a`). Then `unattributed rows: <n>`. Exact formatting is yours.

## Worked example (must hold)

runs: start run-a T1, end run-a T3 green. Ledger: orchestrator snapshots (same agent_id, model) at T0 cost 0.01,
T2 cost 0.03, T4 cost 0.07; doer row at T2:30 cost 0.002; runner row at T2:45 cost 0.001; doer row at T5.
→ run-a: `dispatches 1`, `usd.doer 0.002`, `usd.ops 0.001`, `usd.orchestrator 0.06` (0.07 − 0.01),
`usd.total 0.063`; `unattributed_rows 1` (the T5 doer row; orchestrator rows never count).
Wrong reading to avoid: using T2 (last snapshot inside the window) as the end value — gives 0.02.

## Style

ESM, existing file conventions (`die`, `out`, helper functions above the dispatch block). Keep comments short and
specific. No new dependencies.
