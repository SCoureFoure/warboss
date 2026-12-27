# Specs

Durable source of truth for the **harness's own behavior**. One file per
feature: `specs/<feature>.spec.md`. Each spec pairs with regression tests (the
guardrail). Pattern borrowed from the food-journal repo's spec loop.

> **Two layers, kept distinct.** A *spec* here governs a feature of the harness
> we are building (the ledger, the sandbox, the e1a runner). A *contract*
> (`src/contract.ts`) is the runtime membrane the harness freezes for grunts.
> Specs describe how we build; contracts are what we build with. Don't conflate.

The spec pile is an **output**, not a precondition — it fills as features are
touched. Two entry paths converge here:

- **spec-in** — an explicit requirement is consumed → spec → tests.
- **explore-out** — behavior discovered while reading code or running the smoke
  test → written down → covered by tests → captured as spec.

Run the loop with the **`/spec`** skill (`.claude/skills/spec/SKILL.md`):
`SPEC → REUSE-SCAN → CRITERIA→TESTS → BUILD → VERIFY → DEPOSIT`.

## Rules

- Every non-trivial feature deposits `{spec, test}` in the same change set.
- Acceptance criteria map **1:1** to tests at the cheapest layer that proves
  them: pure unit (`node:test`, no network) > injected-fake unit > live `smoke`.
- New behavior on an existing module gets its own AC / spec amendment — never
  bundle silently. The spec is where "same feature or new one?" is answered.
- **Entropy is reduced at authoring time, not at implementation time** (H-6
  lesson). The implementer is a simple machine; the spec author carries the
  burden of decidedness:
  - Every normative sentence (MUST / never / only) names the AC that fails
    when it is violated. An unmapped clause means the spec is not ready to
    freeze.
  - If a rule has two grammatical readings, the AC set must kill the wrong
    one (H-6: "two consecutive attempts that BOTH produced code" survived
    both readings — no AC exercised the failed-gen-between-twins sequence).
  - Rules over order or state (retries, resets, sequences) get one AC per
    distinct transition, not one AC for the happy path.
- Honor inherited thesis constraints and restate the ones a feature rides on in
  its **Constraints** section:
  - **Cost-metered.** Every model call goes through the `Ledger` — no un-metered
    path. Correctness-per-dollar is the metric the thesis is settled on.
  - **Membrane immutability.** A frozen `Contract` is hash-pinned; the runner
    refuses to execute against an unregistered hash.
  - **Hidden battery never leaks.** Held-out cases never appear in any prompt,
    feedback, or logged artifact a grunt could see.
  - **`node:vm` is not a security sandbox.** Adequate only for pure, synchronous
    E1 impls; must be replaced before Phase 4 (tasks gain I/O).
  - **Grunt is a doer, not a planner.** The agent layer is a single
    `messages.create`; the generate→judge→retry loop lives above it.

## Template

```markdown
# Spec — <feature title>

> Status: active · Feature: <slug> · Added: <YYYY-MM-DD> · Maps to: PLAN Phase <n> / <component>
> Source of truth for <what behavior>.

## Requirement
<one paragraph: what the feature does and why>

## Constraints (inherited)
- <the thesis invariants this feature rides on — see Rules above>

## Decisions (pinned <date>)
- <each fork resolved: defaults, edge-case rulings, layering choices>

## Acceptance criteria (Given / When / Then)
1. AC1 — <happy path>
2. AC2 — <edge / failure>
3. ... (one per distinct behavior; new behavior = new AC)

## Verifies-with
- Tests: <path> — <which ACs>
- Falsifies / experiment link: <e.g. E1a success criterion>, or n/a
```

## Index

| Spec | Feature | Maps to | Status |
| ------ | ------- | ------- | ------ |
| [membrane-core](membrane-core.spec.md) | Hash-frozen contract + sandbox + runner + cost ledger + agent layer | Phase 1 + agent layer | active |
| [e1a-harness](e1a-harness.spec.md) | E1a variance experiment runner + duration-parse task assets (rev 3: modal-share C1 + rescore) | Phase 2a (E1a) | active |
| [e1b-harness](e1b-harness.spec.md) | E1b feedback-granularity sub-arms (rev 2: loop delegated to loop-core, dead-run guard) | Phase 2b (E1b) | active |
| [loop-core](loop-core.spec.md) | Retry-in-place loop: generate → judge → feedback → retry, budget, stall, cost-to-green | Phase 2b (core loop) | active |
| [readiness-gate](readiness-gate.spec.md) | Admission check (rev 2: convergence probe = the only gate; `intentProbe` pre-freeze divergence instrument; introspective judges demoted to calibration-only) | Lever 1 (grunt-readiness gate) | active |
| [sandbox-hardening](sandbox-hardening.spec.md) | Process-isolated execution (`node --permission` child) + `judgeAsync` | Phase 4 precondition | active |
| [warboss-decomposition](warboss-decomposition.spec.md) | Intent → requirements → frozen contracts + gate admission; error-coverage mandate (rev 4: fiat-flagging `resolutions`, audit-gap escalation, probe-only admission, prompt-injected requirement cap) | Phase 4 (E2 substrate) | active |
| [e2-contract-authorship](e2-contract-authorship.spec.md) | Human- vs warboss-authored contract driving the same grunt loop; hidden-score happy/error split; pre-registered E2 criterion | Phase 4 (E2) | active |
| [gate-judge-derive](gate-judge-derive.spec.md) | `deriveCheck` mechanical-enumeration readiness instrument + calibration runner (gruntJudge rework) | Lever 1 (gate rework) | active |
| [e3-intent-divergence](e3-intent-divergence.spec.md) | E3: pre-freeze surfacing of underdetermined semantics — rev-4 fiat/escalation flags + `intentProbe` vs the three known E2 misses; pre-registered all-three-surfaced criterion | Phase 4 follow-on (E2 consequence) | active |
| [decompose-run](decompose-run.spec.md) | Thin CLI runner around `decompose`+`admit`; timestamped artifact, dead-run guard (rev 2: jsonl sidecar, `--max-requirements` NaN guard, blessed deadRun-omit/CRLF readings) | Phase 4 integration | active |
| [e4-battery-authoring](e4-battery-authoring.spec.md) | E4: Leader answers escalations → warboss re-authors with locked decisions → re-run E2 on a neutral Leader-battery oracle; closes the kick-back loop end-to-end (rev 4: literal-free authoring-diversity hint in the shared renderer so the author stops echoing ruling inputs — candidate #3 ordering happy-lift; rev 3: `extraCases` per ruling so the decimal class survives an author self-echo + owner ordering rulings; rev 2: prose-only owner decisions + single shared cost-ledger) | Phase 4 follow-on (E3 consequence) | active |
| [kickback-pipeline](kickback-pipeline.spec.md) | Production wiring of the E4 loop: live `decompose-run` emits an owner-answer queue from its escalations, owner hand-fills it, a `--reauthor-from`/`--answers` mode folds the decisions back into a fresh decompose; shared `src/kickback.ts` (`renderDecisionBlock` + rev-2 `DECISION_DIVERSITY_HINT`, `loadOwnerAnswers`) | Phase 4 follow-on (E4 consequence #1, rev 2 = #3) | active |
| [multi-task-replication](multi-task-replication.spec.md) | Replicate E4 on a second task (`parse-range`); generalize `loadLeaderAnswers` coverage check to a per-task `contested.json` so `runE4 --task` is task-agnostic | Phase 4 follow-on (E4 consequence #4) | active |
| [probe-signature](probe-signature.spec.md) | Optional task-asset `signature` threaded to the E3 intent probe; closes the H-20 `signature=""` fail-up | Lever 1 / E3 rev 2 | active |
| [intent-probe-viability](intent-probe-viability.spec.md) | `intentProbe` rev 3: split nonviable into `noEntry` vs genuine all-reject; scaffold the default probe system string | Lever 1 / E3 rev 2 | active |
| [cost-ledger](cost-ledger.spec.md) | One pricing/role core (`cost-core.mjs`) for meters, `ledger.mjs` and the dashboard; rows priced at read time; legacy 1h-split rows shown as a range; non-doer subagents out of the doer band; dollars lead, partial totals withhold ratios; harness `ModelSpec` cache rates pinned to `tiers.json` | warboss-horde metering + Phase 1 cost ledger | active |
| [hone-loop](hone-loop.spec.md) | Meta loop that improves the delegate skill from its own outputs. Phase 1 (built): explicit `run start`/`run end` events stamped with `plugin_version` + `skill_hash`, window-attributed run cost (orchestrator as snapshot delta), `runs` board with a per-skill-version scoreboard. Phase 1.1 (built): `runs --root <dir>` merges the boards of every repo under a directory, attribution still per repo. Phase 1.2 (built): `run defect` for owner-reported defects and a quality / owner time / efficiency scorecard per version, never one blended score. Phases 2–5 (lessons log, eval battery, retro, retro-due hook) planned | warboss-horde meta loop | active |
| [local-models](local-models.spec.md) | Local Ollama models through the grunt layer: explicit `thinking: disabled`, per-agent thinking default, $0 `localModelSpec`, `localClient`; `local-think` runner comparing thinking on vs off on correctness per second | agent layer + experiment runners | active |
| [e3-needle-matcher](e3-needle-matcher.spec.md) | E3 evaluator rev 2: tighten `E3_NEEDLES` to literals + unambiguous phrases; kill the decimal substring false positive | E3 rev 2 | active |
