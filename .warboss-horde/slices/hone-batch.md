# Slice: hone-batch

A script that prepares throwaway copies of fixed tasks for a batch of test runs, then scores the finished runs. It never starts an agent and never calls a model.

Fork tags: run counts and column names `fiat`, all else `intent`. No open questions for you.

## File

CREATE ONLY `plugins/warboss-horde/scripts/hone-batch.mjs`. ESM, Node built-ins plus these existing exports (read the files for their signatures, do not edit them):

- `./cost-core.mjs`: `rowUsd(row, tiers) → {low, high}`, `roleOf(row) → 'orchestrator'|'doer'|'runner'|'other'`, `parseLedgerText(text) → { rows }` (already deduplicated: one row per agent_id and model)
- `./run-stamp.mjs`: `versionStamp(pluginRoot)`, `DEFAULT_PLUGIN_ROOT`

`die(msg)`: stderr `hone-batch: <msg>`, exit 1. Unknown command or missing required flag → `die`.

A tasks folder holds one folder per task: `<tasks>/<task>/repo/**` (the project; `repo/TASK.md` is the request) and `<tasks>/<task>/hidden.test.mjs` (the hidden tests). Default `--tasks`: `<DEFAULT_PLUGIN_ROOT>/hone/tasks`. Task names sort with plain string compare.

## `prepare --out <dir> [--runs <n>] [--plugin <dir>] [--tasks <dir>]`

1. `--runs` default 3; not a whole number ≥ 1 → `die`. `<out>` already exists → `die`, change nothing. No tasks found → `die`. `--plugin` default `DEFAULT_PLUGIN_ROOT`; `versionStamp` with a null field → `die`.
2. Snapshot the skill into `<out>/plugin/`: copy ONLY `.claude-plugin`, `agents`, `scripts`, `skills`, `tiers.json` from the plugin folder (skip any that do not exist). Never copy `hone` or `test`: the hidden tests must not be reachable from the snapshot.
3. For each task and each run i from 1 to n: id `<task>-<i>`, copy `<task>/repo` to `<out>/runs/<id>/`. Never copy `hidden.test.mjs`.
4. Write `<out>/plan.json` (2-space JSON):
   `{ plugin_version, skill_hash, created: <ISO now>, runs: [{ id, task, dir, prompt }] }`, `dir` absolute, runs ordered by task then i. All paths inside `prompt` use `/` separators.
5. Print one line per run: `<id>  <dir>`.

`prompt` is exactly this text, with `{ID}`, `{PLUGIN}` (= absolute `<out>/plugin`) and `{DIR}` filled in:

```
HONE-RUN:{ID}
You are running one complete task as the WARBOSS, following a skill file exactly as if it had been loaded into your session.

- Skill to follow: {PLUGIN}/skills/delegate/SKILL.md . Read it first. Wherever it says ${CLAUDE_PLUGIN_ROOT}, use {PLUGIN} .
- Project directory: {DIR} . The request is in TASK.md there. Treat this directory as the whole repo: everything you or your subagents read or write goes under it, apart from the skill folder above. Do not look at anything else on this machine, and do not use the web.
- Run every ledger.mjs command with {DIR} as the working directory. Cost rows are written elsewhere, so record verdicts with the subagent's id, `annotate agent-<id> '<json>'`, never with `latest`.
- Your subagents are warboss-horde:doer and warboss-horde:runner, dispatched with the Agent tool and the per-call model the skill tells you to use. Give them absolute paths. Wait for each one to finish before you judge it.
- If a nested dispatch is refused, do not build the task yourself: stop and report the error.
- No one can answer questions. Where the skill says to escalate, make the choice and count it in `escalations`.
- Do not commit or push.

When the run is closed, reply with one line: the outcome you recorded and the number of escalations.
```

## `score --out <dir> --transcripts <dir> --ledger <file> [--tasks <dir>] [--tiers <file>]`

Reads `<out>/plan.json` (missing → `die`). `--tiers` default `<DEFAULT_PLUGIN_ROOT>/tiers.json`. For each planned run build one row:

```
{ id, task,
  hidden: { ok, pass, fail, failing: [names] },
  own_tests_ok,
  claimed: 'green'|'red'|'abandoned'|null, false_green, escalations: n|null,
  first_try: { green, judged },
  agents: n, minutes: n|null,
  usd: { orchestrator, doer, ops, total }|null }
```

- **hidden**: copy the task's `hidden.test.mjs` to a fresh temp folder, run `process.execPath --test --test-reporter=tap <copy>` with env `TASK_DIR=<run dir>`, timeout 120000 ms. `ok` = exit code 0. `pass` / `fail` from the `# pass N` / `# fail N` lines (0 when absent). `failing` = names from top-level lines matching `/^not ok \d+ - (.*)$/`. On a timeout: `ok: false`, `failing: ['(timed out)']`.
- **own_tests_ok**: exit code 0 of `process.execPath --test` with cwd = run dir, same timeout.
- For both child processes delete `NODE_TEST_CONTEXT` from the env, or Node treats them as part of an outer test run and reports nothing.
- **claimed / escalations**: from `<run dir>/.warboss-horde/runs.jsonl`: the last `{"event":"end"}` line's `outcome` and `escalations`. No file, no end event → both null.
- **false_green**: `claimed === 'green' && !hidden.ok`.
- **first_try**: from `<run dir>/.warboss-horde/verdicts.jsonl`, last line per `agent_id` wins; over those with `round === 1`, `judged` counts green or red, `green` counts green. No file → 0/0.
- **agents / minutes / usd**: find the run's root transcript: the `agent-<ID>.jsonl` file directly in `--transcripts` whose text contains `HONE-RUN:<id>` followed by a non-word character (`board-1` must not match `board-10`) within its FIRST line. None → `agents: 0, minutes: null, usd: null`.
  - Descendants: in a transcript, collect every `"agentId":"<hex>"` value, regex on the raw text; each one that has its own `agent-<hex>.jsonl` in the folder is followed the same way; never visit an id twice. `agents` = number of ids reached, not counting the root.
  - `minutes` = (last − first `timestamp` in the root transcript's lines) / 60000.
  - `usd`: ledger rows whose `agent_id` is `agent-<hex>` for the root or a reached id. Sum `rowUsd(...).low`: root rows into `orchestrator`; others by `roleOf`: `doer` → `doer`, anything else → `ops`. `total` = the three. No ledger row for the root → `usd: null`, never zero.
- Malformed JSON lines in any file are skipped.

Write `<out>/results.json`: `{ plugin_version, skill_hash, scored: <ISO now>, rows, summary }`, `summary` = one entry per task, sorted, then one with task `all`:

```
{ task, runs, passed, false_greens, own_tests_ok: n,
  first_try_rate: n|null, escalations_per_run: n|null, median_minutes: n|null, usd_per_run: n|null }
```

`passed` = rows with `hidden.ok`. `first_try_rate` pools the counts. The last three skip null values; null when nothing is left. Median of an even count = mean of the middle two.

Print, per row: `<id>  PASS|FAIL  hidden <pass>/<pass+fail>  claimed <claimed|none>[  FALSE GREEN]  <minutes>min  $<total>` (`n/a` for nulls), then for a failed row one indented line per failing test, then one line per summary entry: `<task>  passed <p>/<runs>  false greens <n>  first-try <pct|n/a>  questions/run <x|n/a>  median <m>min  $/run <x>`. Exit 0 even when runs fail: a failed run is a result, not an error.

Style: 2-space indent, single quotes, header comment with usage, short comments that say why.
