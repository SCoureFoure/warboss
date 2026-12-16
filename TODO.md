# TODO

**Proof rule:** one new thing at a time. Each "Now" item ends with something runnable (a command that passes or
fails), not only a spec. An item with no pass/fail check is not ready — convert it (research, prototype,
groundwork) or park it under "Waiting on Leader".

Settled forks live in [docs/decisions.md](docs/decisions.md); it overrides the specs where they disagree.
Finding ids below (`core F4`, `plugin F8`, ...) point into `.warboss-horde/out/review-*.md` from the 2026-10-08 review.

## Now

1. **Idle relay audit r3 — DONE 2026-12-06** (`.warboss-horde/out/audit-r3/summary.md` vs `audit-r2`). Cache
   rebuilds after a >60 min gap fell from 12.15% of spend (r2; 12.4% baseline in r1) to **5.30%**. Caveats: r3 sees
   only 11 sessions ($99) against r2's 34 ($239), because older transcripts have aged out, so the two windows hold
   different sessions. Idle gaps still happen (6 gaps in 4 sessions), and the restart counterfactual says a relay
   at each one would still save 17-22% ($15-19). The relay helps; it is not always taken. Next check: whether
   those 6 gaps got the relay prompt and ignored it, or never got it.

2. **Orchestrator file-traffic experiments** (2026-10-21, from `.warboss-horde/out/research-*.md`). Claim under
   test: most orchestrator cost is files passed around (reads in, contracts out), not execution.
   - **X0, prefix attribution — DONE 2026-10-21, PASS.** `audit.mjs` prices every block entering the prefix
     (`test/audit-x0.test.mjs`; run in `.warboss-horde/out/audit-x0/summary.md`, 36 sessions, $248). File share
     42.6% of attributed cost vs execution 5.3%. Top file classes: Read of src $17.29, Write of slices $10.25,
     Read of `.warboss-horde/` $5.55, Edit $5.29. Caveat: attribution covers 40.9% of read+write; the rest is mostly
     base prefix (B 47k x n calls) plus chars/4 undercount, so file traffic is ~20% of total spend, the biggest
     attributable slice but not a majority of the bill. Thinking is 28.8% of attributed. Next: X1 + X2.
   - **X1, drafter rung** (exergy matching, stigmergy, ant scouts). A MID doer reads code + intent and drafts the
     contract with a `forks:` list; the orchestrator reads only the draft. PASS: orchestrator $/green -30%, green
     rate within -5 pts. KILL: orchestrator rewrites > 50% of drafts, or two drafters' fork lists disagree.
   - **X2, contract = visible test file.** First used on X0 itself (`.warboss-horde/slices/audit-x0.md` points at
     the test). PASS: authoring output per slice -40%.
   - **X3, doer self-check** (ants: informed by the environment; fresh, small groups). Doer Bash limited by a hook
     to the contract's `selfcheck:` command (visible tests); hidden battery stays with the orchestrator. PASS: <= 3
     orchestrator calls per green slice, hidden-battery pass rate does not drop.
   - **X5, stall noise-kick** (ants D5; replaces batching). On a stall, a fresh doer with a different framing and the
     same contract, versus a same-framing retry. Offline check on 2026-10-21: only 10 red verdicts in all ledgers
     (all trickshot), under the n >= 30 needed. Unresolved offline; needs a live arm.
   - **X1/X2 pilot — DONE 2026-10-21** (`experiments/orchestrator/report.md`; harness `run.mjs`, `report.mjs`,
     `tasks.json`; 3 tasks x 3 arms x 3 reps, Opus orchestrator, hidden battery = real post-fix tests; ~$16.3 spent
     incl. runs lost to the usage limit).
     - A (baseline): 9/9 green, orchestrator $0.591/run, 11.1 calls, total $0.600/green.
     - **X1 drafter: MIDDLE.** 8/9 green. Orchestrator $0.415/run (-30%), 7.4 calls (-33%), zero src reads, but
       orchestrator $/green only -21% (needed -30%) and the Sonnet drafter ($0.13/run) brings total $/green to
       $0.615 (+2.5%). Cost moved down the ladder; it did not shrink. Next: Haiku drafter, and a task with bigger reads.
     - **X2 contract = test: KILL.** 7/9 green; authoring tokens -3% (needed -40%); orchestrator $/run -6%. The
       orchestrator still wrote a prose contract.
     - All 3 reds are one fork in my kick intent: the escalation error message order vs the hidden regex
       `/answers\[0\].*escalation/` (A 0/3, X1 1/3, X2 2/3 hit it). Author defect (under_decided), not an arm
       effect at n=3; pin the order in `tasks.json` before reps 4+. (Pinned 2026-10-21.)
   - **X6, code-run doer loop — MIDDLE, 2026-10-21** (branch `exp/orchestrator-tier`; `experiments/orchestrator/
     doer-loop.mjs`). The orchestrator authors the slice; a script runs fresh haiku doers, judges each try with the
     verify command and feeds failures back; the orchestrator sees one verdict. PASS: total $/green <= $0.42 (-30%)
     with >= 8/9 green. KILL: <= 6/9 green, or orchestrator $/run not below A.
     - 9/9 runs (4 finished 2026-10-22 after the session limit): 9/9 green, total $/green $0.568 (-5% vs A),
       orchestrator $/run $0.553 (-6%), 8.9 calls vs 11.1. gate alone was +4% vs A.
     - **Haiku went green on try 1 in 8 of 9; kick r3 went red then green on try 2 inside the loop**, with no
       orchestrator round. So the loop works, but these tasks rarely need retries: the cost is a per-slice
       orchestrator floor (~$0.45: authoring, src reads, base prefix), not judging.
     - **Cache TTL finding (2026-10-22).** Every orchestrator cache write in every A and X6 run is billed at the
       1-hour rate ($8/M on Opus 5.5); writes are 60-70% of each run's cost. `FORCE_PROMPT_CACHING_5M=1` flips
       Claude Code to 5-minute writes ($5/M), verified on a live haiku call (-32%). Repriced offline, orchestrator
       $/run drops ~24% for A ($0.591 -> $0.450) and X6 ($0.575 -> $0.426), with no behaviour change. `run.mjs
       --ttl5m` and doer-loop now pin it. Not yet confirmed live on a full run; not yet decided for interactive
       sessions, where gaps over 5 minutes turn reads into rewrites (replay the audit's idle gaps to price that).
     - Next: the floor, not the loop. X7 (slicer predicts the slice's diff: files, size, outcome; doer-loop flags a
       mismatch; prediction vs actual logged for rung calibration). The loop only pays on tasks hard enough to retry.
   - **Trips count — DONE 2026-12-03** (`experiments/orchestrator/trips.mjs`, output `trips.md`, contract
     `.warboss-horde/slices/trips-classify.md`). Classifies each orchestrator call in the 36 kept runs and counts
     explore calls before and after the first slice write. X1 (drafter) makes 0 explore calls. A, X2 and X6 make
     2.3-2.9 before the contract and 0.6-1.0 after it. Most exploring happens before the contract is written, which
     supports aiming X7 at the per-slice floor rather than at second trips.
   - X1-X3 and X5 spend API money: paired runs on past slices, >= 3 reps per arm, owner-gated.

## Next

- **Cache TTL for interactive sessions** (parked 2026-10-22). Offline, free: reprice every real session under
  1h TTL, 5m TTL, 5m + keep-warm pings (cache-maxxer's approach, ~$0.04/ping at 200k on Opus 5.5) and the idle
  relay, using the audit's idle gaps. Decides whether the plugin sets `FORCE_PROMPT_CACHING_5M=1` by default. Then
  one live A `--ttl5m` check (~$1.40) to confirm the -24% offline repricing.
- **LOW-first rung gate** (parked 2026-10-22). Doers ran MID 24 times vs LOW 19 with no LOW red; X6 haiku went
  green on try 1 in 8/9. A PreToolUse hook on Agent could block a doer above haiku unless the slice names a reason
  or the slice already went red at LOW. Doer spend is ~8% of the bill, so the ceiling is ~6%.
- **Cache hit rate + rebuild cause on the dashboard** (idea from cache-maxxer): both computable from transcripts
  the meter already reads.
- **Grunt calls send no `cache_control`** (`src/agent.ts:104`). One top-level field; small win (haiku, short
  prompts, parallel probes miss anyway).
- **Stream-split double count** (`src/hooks/cost-from-transcript.ts:119`, core F4) — moot for live metering since
  2026-12-03: the project hook that ran it is unwired (cost-ledger D10). Delete `src/hooks/record-cost.ts` and
  `cost-from-transcript.ts` with their tests, or keep them as a library; undecided.
- **Reconcile the ledger against `/cost`** for one real session (cost-ledger scoreboard): ledger total within ~2% of
  `/cost`. Needs the owner to read `/cost` at session end.
- **Re-meter legacy rows from transcripts** (optional). 59 rows in `.warboss-horde/archive/2026-12-03-ledger.jsonl`
  predate the 1h cache-write split and show as a range; the transcripts under `~/.claude/projects/` can settle them
  exactly while they still exist. The live ledger was rotated 2026-12-03, so fresh rows are unaffected.
- **Rescore past E1b / E2 verdicts** under the corrected `meanCostPerGreenSession` (total cost / green count).
  Offline, from stored `reports/` artifacts. Unknown whether any verdict flips.
- **Untested acceptance criteria** (drift F1, F2): membrane-core AC21, AC22 and readiness-gate AC21 have no test.
  Unconfirmed — the check grepped ids across all of `test/`, not per spec.
- **Runner helper duplication** (experiment F10-F12): `runWithConcurrency` in 5 files, `getArg` in 8, the timestamp
  builder in 8. Extract to one module.
- **Doc drift** (drift F5-F8): `CLAUDE.md:139` links `agents/doer.md` (lives under `plugins/warboss-horde/`);
  `npm test` is described as the harness suite only but also runs the horde suite; `specs/README.md` omits the
  gate-calibration spec; `src/models.ts` is named by no spec.
- **Smaller review findings not yet triaged**: core F5, F7; experiment F3-F9; plugin F10, F11.

## Waiting on Leader

- **Warn-mode hook field.** `bash-gate.mjs` warn mode now emits `hookSpecificOutput.additionalContext`. The test
  proves the output shape, not that Claude Code surfaces it. Needs one live check with `WARBOSS_BASH_GATE=warn`.
- **Fiat forks to confirm** — listed in [docs/decisions.md](docs/decisions.md) under "Fiat to confirm".
- **Keep this file?** `TODO.md` and `docs/decisions.md` were created on 2026-10-08 to trial the session prompt.
  The delegate skill says a repo with no per-effort work item should carry fog in-session rather than in a file.
  Decide whether these two files replace that rule here.

## Done

- 2026-12-06 — Resume skill vs bash gate (plugin 0.6.1): `node .../resume-brief.mjs` joins the control-plane
  exemption in `bash-gate.mjs`, same no-shell-operator guard as ledger/dashboard. Live after
  `claude plugin update warboss-horde@warboss-marketplace` and a restart.

- 2026-12-06 — Amend is additive-only (`specs/warboss-decomposition.spec.md` rev 7, AC19, branch
  `fix/amend-additive`): confirmed that the amend reply replaced the drafts wholesale. It is now checked against the
  pre-amend drafts after `validateDrafts`. Any change to ids, `requirement`, `entry`, `signature`, or an existing
  example or resolution rejects the whole amend: pre-amend drafts freeze, gaps carry, and an `<amend-rejected>`
  sentinel lands in `auditGaps`. Fiat to confirm: reject-and-carry rather than throw (see docs/decisions.md).

- 2026-12-03 — Cost ledger proportions (`specs/cost-ledger.spec.md`, branch `fix/cost-ledger`): one pricing core,
  read-time pricing (replaces the `est_usd: null` backfill item), non-doer subagents out of the doer band, dollars
  lead, partial totals withhold ratios, fast mode / web search / 5.2 prices, derived manual blend, harness cache
  rates pinned to `tiers.json`, project record-cost hook unwired.

- 2026-10-21 — Ledger root walks up from the starting cwd to the nearest `.warboss-horde/` owner, bounded by the
  git root (plugin F8). Stray plugin ledgers parked in `.warboss-horde/out/stray-ledgers/`. A stray
  `C:\Users\SCora\.warboss-horde` exists outside any repo; left alone (no longer reachable by the walk).
- 2026-10-21 — Base-prefix cuts: warboss interactive base measured 37.2k -> 27.7k headless; delegate skill trimmed.

- 2026-10-08 — Repo review, 5 read-only slices, 43 findings. Lives in `.warboss-horde/out/review-*.md`.
- 2026-10-08 — `Contract.freeze` clones and deep-freezes examples; hash is lossless for `NaN`, `Infinity`, `-0`,
  nested `undefined`. `src/contract.ts`, membrane-core AC23-AC29.
- 2026-10-08 — A `throws` case passes only when the entry function itself threw; sandbox results carry a failure
  `kind`; child output is shape-validated. `src/sandbox*.ts`, `src/sandbox-child.mjs`, `src/runner.ts`.
- 2026-10-08 — `meanCostPerGreenSession` is total cost / green count, as the spec says. `src/experiment/e1b.ts`.
- 2026-10-08 — A run or rescore missing arm A, B, or C fails every criterion. `src/experiment/analysis.ts`
  (`evaluateCriteriaOrFail`), `e1a.ts`, `rescore.ts` (`rescoreCriteria`).
- 2026-10-08 — Zero survivors is never `ready`, in vector and outcome probe modes. `src/gate.ts`,
  readiness-gate AC22-AC25.
- 2026-10-08 — `loadOwnerAnswers` type-checks every field; `requirementId` default now applies. `src/kickback.ts`.
- 2026-10-08 — Bash gate: exact subagent / inline / exempt-command matching; warn mode no longer auto-approves.
  `plugins/warboss-horde/hooks/bash-gate.mjs`.
- 2026-10-08 — Subagent meter re-records a dispatch whose totals grew; `annotate latest` refuses on a tie.
  `plugins/warboss-horde/scripts/meter-subagent.mjs`, `ledger.mjs`.
- 2026-10-08 — Tests for the three untested scripts: `plugins/warboss-horde/test/meter-orchestrator.test.mjs`,
  `plugins/warboss-horde/test/dashboard.test.mjs`, `test/record-cost.test.ts`. Dashboard no longer crashes on an
  unparseable `ts` (`dashboard.mjs` `costChart`).
