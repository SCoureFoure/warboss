# Spec — Hone loop: the delegate skill improves from its own run outputs

> Status: active (phases 1, 1.1, 1.2, 2a, 3a, 4) · planned (phases 2b, 3, 5) · Feature: hone-loop · Added: 2026-12-16 · Maps to: warboss-horde meta loop (`plugins/warboss-horde/scripts/ledger.mjs`, `scripts/run-stamp.mjs`, `skills/delegate/SKILL.md`)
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
| 1.1 | Cross-repo board: `runs --root <dir>` merges the boards of every repo under a directory | phase 1 shipped | **this spec, built** |
| 1.2 | Scorecard: owner-reported defects, and quality / owner time / efficiency per skill version | phase 1.1 shipped | **this spec, built** |
| 2a | Lessons log, recording: a one-line `note` on every red verdict | — | **this spec, built** |
| 2b | Lessons log, reading: Step 3 uses past notes | a tested gain on the battery | planned |
| 3 | Eval battery: frozen tasks + hidden verify, K ≥ 3 runs per version | phase 2 shipped | planned |
| 3a | Batch tooling: fixed tasks under `hone/tasks/`, `hone-batch.mjs prepare` and `score`, run by in-session subagents | phase 1.2 shipped (phase 2 moved after it, owner decision 2026-12-16) | **this spec, built** |
| 4 | `/warboss-horde:hone`: review since the last one, ≤ 3 proposals, test one in a copy, compare, owner decides, decision log | phase 3 battery has ≥ 3 tasks | **this spec, built** |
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
  discipline are visible. Only rows at or after the first recorded run on the board count (D17). Orchestrator rows are cumulative snapshots that span runs, so they are never unattributed;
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
- **D11 `intent` — one board over many repos, attribution still per repo.** Delegation happens in many repos and each
  has its own `runs.jsonl`, so a single-repo board cannot score a skill version. `runs --root <dir>` finds every
  `.warboss-horde/` directory under `<dir>` that holds a `runs.jsonl` or a `ledger.jsonl`, builds each repo's board from
  that repo's own three files, and merges the results. A ledger row is only ever matched against runs of its own
  repo: windows in two repos can overlap. `by_version` is computed once, over the merged runs. Discovery uses the
  same walk and the same skipped directories as `dashboard.mjs` (shared `scripts/discover.mjs`).
- **D12 `fiat` — the cross-repo board is opt-in.** Without `--root`, `runs` reads the current repo only and its output
  is unchanged. There is no default root, because the plugin cannot know where a user keeps their repos.
- **D13 `intent` — `--root` fails closed.** It is only valid with `runs`, and it cannot be combined with `--file`,
  `--runs` or `--verdicts`. `WARBOSS_LEDGER`, `WARBOSS_RUNS` and `WARBOSS_VERDICTS` are ignored under `--root`: each
  names one file and would make every repo read the same one.
- **D14 `intent` — a scorecard, never one score.** The board reports three groups per skill version, in this order:
  quality, owner time, efficiency. They are never combined into one number, because a blend lets savings hide a
  quality loss. A skill change that lowers quality is rejected whatever it saves.
- **D15 `intent` — a defect is owner-reported and belongs to a green run.** `green` only proves that the verify passed.
  `run defect` records something the owner found wrong afterwards. The WARBOSS never logs a defect it inferred by
  itself. A run that is open, `red` or `abandoned` has no escaped defect, so those are refused. A defect can be
  logged while another run is open, because the fix is often its own run.
- **D16 `fiat` — aggregate definitions.** All are over closed runs. `clean_green_rate` = green runs with no defect /
  closed runs. `first_try_rate` = green verdicts with `round: 1` / all verdicts with `round: 1`. `escalations_per_run`
  is the mean over runs that recorded `escalations`. `median_minutes` is a median, because one run left open over a
  break would dominate a mean. Each is `null` when its denominator is zero.
- **D17 `intent` — unattributed counts start with the first recorded run.** Rows older than the earliest `started` on
  the board predate run tracking and say nothing about run discipline. Under `--root` the cutoff is the earliest
  `started` over all repos, so a repo that delegates and never opens a run still shows up. With no runs the count is 0.
- **D18 `intent` — batches run as in-session subagents, not through the API.** Owner constraint. A test agent plays the
  WARBOSS on a throwaway copy of a task and follows a SKILL.md given by path. The script only prepares and scores; the
  session starts the agents. This tests the SKILL.md text only: `doer` and `runner` definitions come from the loaded plugin.
- **D19 `intent` — the skill under test is a snapshot.** The plugin is loaded live from its folder, so a candidate edited in
  place would reach the owner's real work. `prepare` copies the version under test.
- **D20 `intent` — hidden tests stay hidden.** They live beside the task, never in its `repo/` or in the snapshot, and no
  prompt mentions them. Each assertion must follow from the task's request, README or existing code.
- **D21 `intent` — a false green is reported by itself.** The run claimed `green` and the hidden tests failed. It is the
  closest measure of "passed, then broke on the owner".
- **D22 `intent` — cost joins by agent id.** Rows of nested agents land in the ledger of the repo the session started in.
  `score` finds the test agent's transcript by its `HONE-RUN:<id>` marker and follows the agent ids in it.
- **D23 `intent` — tasks from private repos stay local.** They live under `.warboss-horde/hone-tasks/` (git-ignored) and are
  added with a second `--tasks`. A `task.json` gives the install command, the project's own tests and the hidden-test
  command. Every run installs its own dependencies, because copied workspace links point back at the original.
- **D24 `evidence` — no scout step (tested 2026-12-17).** Candidate `bb0140bf8cd0` sent one haiku scout to read a large
  project before the orchestrator did. Three runs of the real-project task against three on `d9285fa55119`: both passed
  3/3, median time rose from 7.1 to 13.0 minutes, cost per run from $2.14 to $2.30. The orchestrator got $0.34 cheaper, but
  worker cost rose by $0.50: the scouts passed 100,000 prompt tokens, where haiku costs five times as much. The
  orchestrator also reopened files, so part of the reading was paid twice. Rejected.
- **D25 `evidence` — every red carries a note.** Of 118 reds on record, 77 had none, and Claude Code deletes a session after
  about 30 days. For 29 of the 73 authoring reds the reason could not be found again. The note is the lessons log: it is
  written when the reason is known and stays in `verdicts.jsonl`. No separate file. Step 3 does not read it yet; that is a
  skill change that needs its own test.
- **D26 `evidence` — no "unchecked numbers" rule yet (2026-12-17).** 25 of 73 past authoring reds had an expected value nobody
  had checked. A map-generation task built to provoke this passed 3/3 on `80ce89ac90d9` at $2.13 and 9.1 minutes median, with
  8 of 9 first tries green. The one red was this mistake and cost about a minute. An effect that small cannot be shown
  with three runs per version, so the rule stays out until recorded notes show the mistake is still common.
- **D27 `intent` — the skill leads, the scripts count.** `/warboss-horde:hone` holds the judgment; `hone-review.mjs` gathers the
  evidence and compares two results. It never starts an agent and never edits a skill.
- **D28 `intent` — overlapping ranges are `unclear`.** With three runs per version a difference counts only when every run of one
  side beats every run of the other. A quality gain over a few runs goes to the owner; a quality loss is always a reject.
- **D29 `fiat` — the next review starts at the newest `reviewed` time.** Not at the decision time: failures recorded while a test
  was running would be skipped.

## Interface

```
node ledger.mjs run start '{"task":"<slug>"}'      # prints the new run_id
node ledger.mjs run end '{"outcome":"green","escalations":1}'
node ledger.mjs run defect '{"run_id":"latest","what":"<what broke>"}'
node ledger.mjs run status                         # open run or "no open run"; exit 0
node ledger.mjs runs [--json]
node ledger.mjs runs --root <dir> [--json]         # merged board of every repo under <dir>
```

`discover.mjs` exports `discoverHordes(root) → [{ project, dir, hordeDir }]`, one entry per `.warboss-horde/`
directory under `root`. Under `--root`, each run in the `runs --json` output also carries `"project"`: the repo path
relative to `<dir>` with `/` separators, or `.` for `<dir>` itself. Merged runs are ordered by `started`.

`runs.jsonl` events:

```
{"event":"start","run_id":"run-…","ts":"<iso>","task":"…","plugin_version":"0.7.0","skill_hash":"<12 hex>"}
{"event":"end","run_id":"run-…","ts":"<iso>","outcome":"green","escalations":1}
{"event":"defect","run_id":"run-…","ts":"<iso>","what":"…"}
```

`run-stamp.mjs` exports `versionStamp(pluginRoot) → { plugin_version: string|null, skill_hash: string|null }`.

`runs --json` shape:

```
{
  "runs": [{
    "run_id", "task", "plugin_version", "skill_hash",
    "started", "ended": iso|null, "outcome": enum|null, "escalations"?: n, "note"?: s,
    "doer": { "dispatches", "green", "red", "causes": { "<cause>": n },
              "first_try": { "green": n, "judged": n } },
    "defects": [{ "ts", "what" }],
    "usd": { "doer": {low,high}, "ops": {low,high}, "orchestrator": {low,high}|null, "total": {low,high}|null }
  }],
  "by_version": [{ "skill_hash", "plugin_version", "runs", "closed", "green",
                   "green_rate": n|null, "clean_green_rate": n|null, "first_try_rate": n|null, "defects": n,
                   "escalations_per_run": n|null, "median_minutes": n|null,
                   "usd_per_run": {low,high}|null,
                   "usd_split": { "orchestrator": {low,high}, "doer": {low,high}, "ops": {low,high} }|null }],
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
    T4 > T3: `runs --json` counts only the T2 row in R's `doer.dispatches`, and `unattributed_rows` counts T4 only. (D5, D17)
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
21. **AC21 — merged board.** Given repos `a` and `b/c` under root R, each with a `runs.jsonl`, `runs --root R --json`
    lists the runs of both, ordered by `started`, with `project` `"a"` and `"b/c"`. (D11)
22. **AC22 — no cross-repo attribution.** Given overlapping run windows in `a` and `b`, a doer row in `a`'s ledger
    counts only for `a`'s run. A row in `b`'s ledger that is outside `b`'s window and inside `a`'s window is
    unattributed. (D11)
23. **AC23 — versions merge.** One green closed run under hash H in `a` and one red closed run under H in `b` give one
    `by_version` entry for H with `runs=2`, `closed=2`, `green_rate=0.5`, and `usd_per_run` the mean of both totals. (D11)
24. **AC24 — partial repos.** A repo with a ledger and no `runs.jsonl` adds its non-orchestrator rows to
    `unattributed_rows`. A repo with a `runs.jsonl` and no ledger still shows its runs, with 0 dispatches. (D11)
25. **AC25 — misuse is refused.** `--root` with `--file`, `--runs` or `--verdicts`; `--root` with no value; `--root` naming a
    path that is not a directory; `--root` on any command other than `runs`: exit 1, empty stdout, nothing written. (D13)
26. **AC26 — env overrides ignored under `--root`.** With `WARBOSS_LEDGER`, `WARBOSS_RUNS` and `WARBOSS_VERDICTS` all
    pointing at other files, `runs --root R` still reads each repo's own files. (D13)
27. **AC27 — human cross-repo board.** `runs --root R` prints each run_id on a line that also holds its project. With
    no runs under R it prints `no runs recorded` and exits 0. (D9, D11)
28. **AC28 — discovery skips.** `discoverHordes` does not enter `node_modules`, `.git`, `.worktrees`, `worktrees`, or a
    `.warboss-horde` directory. (D11)
29. **AC29 — single-repo board unchanged.** Without `--root`, runs carry no `project` key. (D12)
30. **AC30 — log a defect.** Given a closed green run, `run defect '{"run_id":"<id>","what":"w"}'` exits 0 and appends
    one `defect` event with that run_id, an ISO `ts` and `what`. `"latest"` resolves to the green run with the latest
    `ended`, skipping red, abandoned and open runs. It works while another run is open, and that run stays open. (D15)
31. **AC31 — bad defects are refused.** Missing or empty `what`, missing `run_id`, unknown `run_id`, a run that is open, red or
    abandoned, `latest` with no green run, or invalid JSON: exit 1, nothing appended. (D15)
32. **AC32 — per-run quality.** A run lists its `defects` in logged order, `[]` when none, and counts `first_try` from
    verdicts with `round: 1` only. (D15, D16)
33. **AC33 — scorecard aggregates.** `by_version` reports the D16 fields over closed runs only, `defects` as a total, and
    `usd_split` as means over the same runs as `usd_per_run`, so its three parts sum to it. A version with only open
    runs has `null` for every rate, mean, median and split, and `defects: 0`. (D16)
34. **AC34 — unattributed cutoff.** Rows before the earliest `started` on the board are not counted, under `--root` the
    earliest over all repos. A row at exactly that time inside no window counts. With no runs, the count is 0. (D17)
35. **AC35 — human scorecard.** Each version prints `quality`, `your time` and `efficiency` lines, in that order. A run
    with defects says so on its line. (D14)
36. **AC36 — defect doctrine.** Step 7 of the delegate SKILL.md gives the `run defect` command and limits it to defects the
    user reports. (D15, `delegate-doctrine.test.mjs`)
37. **AC37 — prepare.** Copies every task once per run and writes `plan.json`, ordered by task then run, with the version
    stamp and a filled-in prompt per run. (D18, D19)
38. **AC38 — nothing hidden leaks.** No prepared file or prompt holds or mentions the hidden tests. (D20)
39. **AC39 — prepare refuses.** Existing output folder, bad run count, no tasks, or an unversioned plugin: exit 1, nothing
    created or changed. (D3, D19)
40. **AC40 — hidden tests decide.** They set pass or fail whatever the run claimed. A `green` claim on a failure is a false
    green. Code that cannot load fails. The project's own tests are reported separately. (D21)
41. **AC41 — unknown is null.** A run that never closed, or has no transcript, has null claims, minutes and cost. (D22)
42. **AC42 — cost join.** Cost covers the test agent and every agent below it, split by role, and no other run's agents. No
    cost row for the test agent gives null, never zero. (D22)
43. **AC43 — first tries.** Round-1 verdicts, last per agent, pooled per task. (D16)
44. **AC44 — install step.** `prepare` skips `node_modules`, runs `setup` in each copy and stops on a failure, naming the
    run. (D23)
45. **AC45 — hidden folder.** Hidden files are put in place only after the project's own tests ran, and are always removed
    again. They never replace a run's file. A command that runs no tests is not a pass. Scoring twice agrees. (D20, D23)
46. **AC46 — choosing tasks.** Several `--tasks` folders merge and `--only` selects. A duplicate or unknown name, or a
    broken `task.json`, is refused before anything is created. (D23)
47. **AC47 — one batch at a time.** A transcript that names the prompt file of another batch is never counted. Two
    transcripts for one run give null, never a pick. A worker that carries a copied marker is not the test agent. (D22)
48. **AC48 — red needs a note.** `annotate` refuses a `red` verdict whose `note` is missing, blank or not a string, and writes
    nothing. Green verdicts stay as they are. (D25)
49. **AC49 — the skill asks for it.** Step 5 tells the WARBOSS to write the note and what belongs in it. (D25)
50. **AC50 — review.** `hone-review.mjs review` merges every repo under `--root` since the newest `reviewed` time, with the last
    verdict per agent: first tries, reds by cause, notes, defects, earlier decisions. (D27, D29)
51. **AC51 — review window and refusals.** `--since` overrides the log. No log means everything. Bad input is refused. (D29)
52. **AC52 — decisions.** `decide` appends one complete decision. An incomplete one is refused and writes nothing. (D27)
53. **AC53 — measures stay apart.** `compare` judges quality, time and cost per job, each alone. Overlap is `unclear`. (D14, D28)
54. **AC54 — suggestion order.** Quality, then time, then cost. An unknown value is never a gain. No shared job is refused. (D28)
55. **AC55 — shipped log.** Every decision in `hone/decisions.jsonl` is complete. (D27)
56. **AC56 — skill doctrine.** The hone skill asks before spending, tests a copy, stays off the API and lets the owner decide. (D18, D19, D27)
57. **AC57 — a run does not know.** The hone skill and its scripts never enter a snapshot. (D20)
58. **AC58 — gate.** `hone-review.mjs` runs inline when the Bash gate is armed; the operator guard still holds. (D27)

## Verifies-with

- Tests: `plugins/warboss-horde/test/run-ledger.test.mjs` — AC1–AC19.
  `plugins/warboss-horde/test/delegate-doctrine.test.mjs` — AC20, AC36, AC49.
  `plugins/warboss-horde/test/runs-root.test.mjs` — AC21–AC29.
  `plugins/warboss-horde/test/run-scorecard.test.mjs` — AC30–AC35.
  `plugins/warboss-horde/test/hone-batch.test.mjs` — AC37–AC47, AC57.
  `plugins/warboss-horde/test/ledger-annotate.test.mjs` — AC48.
  `plugins/warboss-horde/test/hone-review.test.mjs` — AC50–AC56.
  `plugins/warboss-horde/test/bash-gate.test.mjs` — AC58.
- Falsifies / experiment link: n/a for phase 1. Phase 2 may start once the board shows ≥ 5 closed runs.
