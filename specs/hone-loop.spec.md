# Spec — Hone loop: the delegate skill improves from its own run outputs

> Status: active (phase 1) · planned (phases 2–5) · Feature: hone-loop · Added: 2026-12-16 · Maps to: warboss-horde meta loop (`plugins/warboss-horde/scripts/ledger.mjs`, `scripts/run-stamp.mjs`, `skills/delegate/SKILL.md`)
> Source of truth for how a delegate run is recorded, versioned and scored, so changes to the delegate skill can be judged against data.

## Requirement

`/warboss-horde:delegate` is changed today by hand: a problem is noticed in an autopsy, SKILL.md is edited, and
`plugin.json` is bumped. Nothing measures whether the edit made delegation better. The doctrine tests
(`delegate-doctrine.test.mjs`) pin skill **text**, not skill **behavior**.

The hone loop closes this gap with two loops around the skill, adapted from a published `/implement` workflow:

- **Fast loop (every run).** Each red verdict with an authoring cause, and each defect the owner finds after a green,
  becomes one rule in a delegate-scoped lessons log. Step 3 reads the log.
- **Slow loop (every 5 closed runs or 14 days).** A retro reads the run ledger and the lessons log and proposes at
  most 5 SKILL.md edits. Each edit is evaluated before and after on a frozen eval battery. The owner approves. The
  approved edit is a new skill version. Recurring lessons are promoted into skill steps and removed from the log.

Every later phase needs one thing first: **a per-run scoreboard stamped with the skill version that ran.** The cost
ledger has rows per model call, not per run, and no row records which version of the skill produced it. Phase 1
builds that scoreboard and nothing else.

## Phases

| Phase | Adds | Gate to start | Status |
| --- | --- | --- | --- |
| 1 | Run ledger: `run start` / `run end`, version stamp, `runs` board | — | **this spec, built** |
| 2 | Lessons log: one rule per escaped defect, scoped to delegate, read at Step 3 | ≥ 5 closed runs on the phase-1 board | planned |
| 3 | Eval battery: frozen tasks + hidden verify, K ≥ 3 runs per version | phase 2 shipped | planned |
| 4 | `/delegate-retro`: ≤ 5 proposals, before/after on the battery, owner approval, CHANGELOG, lesson promotion | phase 3 battery has ≥ 3 tasks | planned |
| 5 | Retro-due reminder hook (5 closed runs or 14 days since last retro) | phase 4 shipped | planned |

Phases 2–5 get their own ACs when each one starts. They are listed here so the build order stays legible.

Known weaknesses of the source workflow, which phases 3–4 must not copy:

- single-sample evals: LLM variance makes "no case worse" on one sample close to a coin flip, so phase 3 uses K ≥ 3
  samples per case and compares pass rates;
- no held-out set: phase 3 keeps a hidden verify per task that the retro never reads (hidden-battery rule);
- the model labels its own escaped defects: phase 2 records the red `cause` the WARBOSS already assigns, plus owner
  corrections, and never a defect the model infers on its own;
- no cost column: every phase-1 run row carries dollars, so the retro scores correctness-per-dollar.

## Constraints (inherited)

- **Cost-metered.** Run cost is computed from the existing ledger rows. Phase 1 adds no new model call and no new
  meter. The meters (`meter-subagent.mjs`, `meter-orchestrator.mjs`) are not changed.
- **Ledger is append-only.** Run events go to a sibling `runs.jsonl`. The cost ledger and `verdicts.jsonl` are never
  mutated (same rule as `annotate`).
- **Read-time pricing.** Run dollars use `rowUsd` / `sumUsd` from `cost-core.mjs` (see [cost-ledger](cost-ledger.spec.md)).
- **Fail-closed.** A run whose version cannot be stamped is refused. A run cost that cannot be known is shown as
  `null` (pending), never as zero. Ratios over a partial side are withheld.
- **Hooks never break a turn.** Not affected: phase 1 touches no hook.

## Decisions (pinned 2026-12-16)

Each decision is tagged `intent` (follows from the request or code) or `fiat` (chosen to make the spec decidable;
an owner question).

- **D1 `fiat` — a run is explicit.** The WARBOSS calls `run start` when it accepts a task and `run end` when the task
  finishes. A session is not a run: one session can hold several tasks, and one task can span a resumed session.
- **D2 `intent` — version = `plugin_version` + `skill_hash`.** `plugin_version` comes from `.claude-plugin/plugin.json`.
  `skill_hash` is the first 12 hex characters of SHA-256 over `skills/delegate/SKILL.md`, after CRLF→LF. The hash
  changes on any skill edit, even when nobody bumps the version.
  Both are read relative to `ledger.mjs` itself, so the stamp names the installed copy that actually ran.
- **D3 `intent` — no stamp, no run.** When `plugin.json` or SKILL.md cannot be read, `run start` exits 1. An
  unversioned run cannot be scored by a retro.
- **D4 `fiat` — one open run per ledger.** `run start` while a run is open exits 1 and names the open run. No auto-close.
- **D5 `intent` — attribution by time window, not by stamping rows.** A ledger row belongs to run R when
  `R.started ≤ row.ts ≤ R.ended` (ISO strings, lexical compare; an open run has no upper bound). The meters stay
  unchanged. A non-orchestrator row outside every window is counted as **unattributed**, so gaps in run
  discipline are visible. Orchestrator rows are cumulative snapshots that span runs, so they are never unattributed;
  D6 prices them.
- **D6 `intent` — orchestrator cost is a turn-granular delta.** The orchestrator meter appends a cumulative snapshot
  per turn. For each orchestrator `(agent_id, model)` with a snapshot at or after `started`:
  `cost = usd(first snapshot with ts ≥ ended) − usd(last snapshot with ts < started)`. A missing baseline is 0.
  The orchestrator cost is `null` (pending) when **any** such key has no snapshot at or after `ended` (the Stop hook
  has not fired since `run end`), and also when **no** key has a snapshot at or after `started`: `run start` and
  `run end` are orchestrator commands, so a closed run always has orchestrator activity, and its absence means the
  meter has not caught up — never that the cost was zero. An open run's orchestrator cost is always `null`.
  Raw rows are used here, not `parseLedgerText`'s deduplicated rows, because the deduplication
  keeps only the last snapshot.
- **D7 `fiat` — outcome enum `green | red | abandoned`.** `green` = the task's verify passed and the work was
  delivered. `red` = ended without a passing verify. `abandoned` = stopped or escalated before a verdict. Optional
  `escalations` (integer ≥ 0) counts fiat questions surfaced to the owner. Optional `note` (string).
- **D8 `intent` — role split.** In a run window, `doer` rows count as dispatches and as `usd.doer`. `runner` and
  `other` subagent rows count as `usd.ops` and not as dispatches. Doer verdicts join from `verdicts.jsonl` by
  `agent_id`, as in `summary`.
- **D9 `intent` — structured board.** `runs --json` prints the board as JSON (the test membrane). `runs` without
  `--json` prints a human table from the same data.
- **D10 `intent` — file location.** `runs.jsonl` sits beside the ledger, resolved like `verdicts.jsonl`:
  `--runs <path>`, else `$WARBOSS_RUNS`, else `<ledger dir>/runs.jsonl`. `--plugin-root <dir>` overrides the stamp
  source (tests only).

## Interface

```
node ledger.mjs run start '{"task":"<slug>"}'      # prints the new run_id
node ledger.mjs run end '{"outcome":"green","escalations":1}'
node ledger.mjs run status                         # open run or "no open run"; exit 0
node ledger.mjs runs [--json]
```

`runs.jsonl` events:

```
{"event":"start","run_id":"run-…","ts":"<iso>","task":"…","plugin_version":"0.7.0","skill_hash":"<12 hex>"}
{"event":"end","run_id":"run-…","ts":"<iso>","outcome":"green","escalations":1}
```

`run-stamp.mjs` exports `versionStamp(pluginRoot) → { plugin_version: string|null, skill_hash: string|null }`.

`runs --json` shape:

```
{
  "runs": [{
    "run_id", "task", "plugin_version", "skill_hash",
    "started", "ended": iso|null, "outcome": enum|null, "escalations"?: n, "note"?: s,
    "doer": { "dispatches", "green", "red", "causes": { "<cause>": n } },
    "usd": { "doer": {low,high}, "ops": {low,high}, "orchestrator": {low,high}|null, "total": {low,high}|null }
  }],
  "by_version": [{ "skill_hash", "plugin_version", "runs", "closed", "green",
                   "green_rate": n|null, "usd_per_run": {low,high}|null }],
  "unattributed_rows": n
}
```

`green_rate = green outcomes / closed runs` (null when no closed run). `usd_per_run` is the mean `usd.total` over
closed runs whose total is not null (null when there are none). `by_version` groups by `skill_hash`.

## Acceptance criteria (Given / When / Then)

1. **AC1 — start records a stamped run.** Given no open run, when `run start '{"task":"t1"}'` runs, then exit 0,
   stdout contains the run_id, and `runs.jsonl` gains one `start` event with `run_id` matching `^run-`, `task:"t1"`,
   an ISO `ts`, `plugin_version` equal to `plugin.json`'s version, and a 12-hex `skill_hash`. (D2)
2. **AC2 — start rejects bad payload.** Missing `task`, non-string `task`, or invalid JSON: exit 1, `runs.jsonl`
   unchanged.
3. **AC3 — no second open run.** Given an open run, `run start` exits 1, stderr names the open run_id, and
   `runs.jsonl` is unchanged. (D4)
4. **AC4 — end closes the open run.** Given an open run, `run end '{"outcome":"green","escalations":2}'` exits 0 and
   appends one `end` event with the open `run_id`, an ISO `ts`, `outcome`, and `escalations`. (D7)
5. **AC5 — end with no open run.** Given no open run (empty file, or every start already ended), `run end` exits 1
   and appends nothing.
6. **AC6 — end rejects bad payload, run stays open.** `outcome` outside the enum, missing `outcome`, or
   `escalations` not a non-negative integer: exit 1, nothing appended, and a following valid `run end` still
   closes the run. (D7)
7. **AC7 — start after end.** start → end → start succeeds, and the second run_id differs from the first. (D4)
8. **AC8 — skill_hash tracks content, not line endings.** `versionStamp(root)` returns the same hash for a SKILL.md
   with LF and with CRLF line endings, and a different hash when one character of content changes. (D2)
9. **AC9 — no stamp, no run.** With `--plugin-root` pointing at a directory without `skills/delegate/SKILL.md` (or
   without `.claude-plugin/plugin.json`), `run start` exits 1 and appends nothing. (D3)
10. **AC10 — window attribution.** Given run R with `started=T1`, `ended=T3`, doer rows at T0 < T1, T2 inside, and
    T4 > T3: `runs --json` counts only the T2 row in R's `doer.dispatches`, and `unattributed_rows` counts T0 and T4. (D5)
11. **AC11 — window bounds are inclusive.** A doer row with `ts == started` and one with `ts == ended` both belong
    to R. (D5)
12. **AC12 — verdicts join.** Given two doer rows in R, one annotated green and one annotated red with
    `cause:"under_decided"`, R has `doer.green=1`, `doer.red=1`, `doer.causes.under_decided=1`. (D8)
13. **AC13 — ops rows are cost, not dispatches.** A `warboss-horde:runner` row inside R adds to `usd.ops` and not to
    `doer.dispatches` or `usd.doer`. (D8)
14. **AC14 — orchestrator delta.** Given orchestrator snapshots for one `(agent_id, model)` at T0 < started (cost a),
    at T2 inside (cost b), and at T4 > ended (cost c), with T4 the first at or after `ended`: R's
    `usd.orchestrator` equals c − a, and `usd.total` = doer + ops + orchestrator. (D6)
15. **AC15 — missing baseline is zero.** Same as AC14 without the T0 snapshot: `usd.orchestrator` equals c. (D6)
16. **AC16 — pending orchestrator.** A closed run with no orchestrator snapshot at or after `ended`, while a
    snapshot exists inside the window: `usd.orchestrator` is null and `usd.total` is null. The same holds for a
    closed run with no orchestrator snapshot at or after `started` at all. (D6)
17. **AC17 — open run on the board.** An open run appears with `ended:null`, `outcome:null`, `usd.orchestrator:null`,
    `usd.total:null`, and doer rows after `started` attributed to it with no upper bound. (D5, D6)
18. **AC18 — by-version aggregate.** Given two closed runs under hash H (one green, one red, totals x and y) and one
    open run under H: H has `runs=3`, `closed=2`, `green=1`, `green_rate=0.5`, `usd_per_run=(x+y)/2`. A hash with only
    open runs has `green_rate:null`, `usd_per_run:null`. (D9)
19. **AC19 — human board.** `runs` without `--json` exits 0 and prints every run_id. With no runs file it prints
    `no runs recorded` and exits 0.
20. **AC20 — doctrine.** The delegate SKILL.md tells the WARBOSS to call `run start` when a task is accepted and
    `run end` with an outcome when it finishes. (`delegate-doctrine.test.mjs`)

## Verifies-with

- Tests: `plugins/warboss-horde/test/run-ledger.test.mjs` — AC1–AC19.
  `plugins/warboss-horde/test/delegate-doctrine.test.mjs` — AC20.
- Falsifies / experiment link: n/a for phase 1. Phase 2 may start once the board shows ≥ 5 closed runs.
