# Spec — Cost ledger: one pricing core, read-time pricing, honest proportions

> Status: active · Feature: cost-ledger · Added: 2026-12-03 · Maps to: warboss-horde metering (`plugins/warboss-horde/scripts/`) + harness `src/models.ts` / `src/cost.ts`
> Source of truth for how a ledger row becomes dollars, which band a row belongs to, and what the boards may claim.

## Requirement

The ledger exists to measure correctness-per-dollar. Its numbers may be API-equivalent estimates rather than cash,
but every **proportion** it reports (decide:do, tier split, share of spend) must be right, and a number that cannot be
known must be shown as unknown — never silently as zero, never as a precise figure.

A 2026-12-03 audit of this repo's ledger (87 deduplicated rows) found:

- stored `est_usd` was frozen at log time under older price tables: 46/87 rows disagree with the current table,
  $181.95 stored vs $154.06 repriced;
- 59 hook rows predate the 1-hour cache-write split, so their writes cannot be priced exactly;
- `general-purpose` and `web-fetch` subagents were counted as doer dispatches; the dashboard also counted the runner;
- token shares were presented as "the real cost", but a raw token sum adds cache reads (0.025x–0.1x price) to fresh
  input and output (1x): orchestrator 85% of tokens vs 92% of dollars, doer 12% vs 6%;
- the decide:do ratio was printed when unpriced rows had been dropped from one side;
- four copies of `tierForModel`, two of row loading, two meters with copied transcript summing.

This feature moves all pricing and classification into one module, prices rows when they are **read**, and makes the
boards state uncertainty.

## Constraints (inherited)

- **Cost-metered.** Every model call is metered; a metering failure never breaks a turn (hooks exit 0).
- **Fail-closed where uncertain.** An unpriced or malformed row makes a total partial; a partial side withholds any
  ratio computed from it.
- **Ledger is append-only.** Readers never rewrite `ledger.jsonl`; repricing happens in memory.
- **Price sheet is the oracle.** Rates in `tiers.json` come from the official price page (fetched 2026-12-03). Tests
  assert hand-computed dollars from that sheet, not values echoed from the implementation.

## Decisions (pinned 2026-12-03)

- D1 — **Read-time pricing.** A row with token-class columns (`input`, `output`, `cache_read`, `cache_creation`) is
  priced from those columns with the current `tiers.json`; its stored `est_usd` is ignored. A row without class
  columns (manual `add`) uses its stored `est_usd` and is marked `blended`. Otherwise it is `unpriced`.
- D2 — **Rate buckets.** A meter row's class totals are split into rate buckets so read-time pricing stays exact
  per message: `buckets.above` (Haiku 5.5 messages whose prompt exceeded `above.prompt_tokens`) and `buckets.fast`
  (messages with `usage.speed === "fast"`). Base = totals minus buckets. Each bucket holds
  `{input, output, cache_read, cache_creation, cache_creation_1h}`.
- D3 — **Legacy 1h uncertainty is a range.** A class-column row with `cache_creation > 0` and no `cache_creation_1h`
  field is priced twice: all writes at the 5-minute rate (low) and all at the 1-hour rate (high). Kind `approx`.
- D4 — **Fast mode** = every class rate × the model entry's `fast_multiplier` (2 for Fable/Mythos 5.2, Opus 5.5,
  Opus 5 per the sheet; caching multipliers stack on top). A fast bucket on a model with no `fast_multiplier` makes
  the row unpriced.
- D5 — **Web search** = `web_search_requests` × `web_search_usd_per_request` (0.01) from `tiers.json`.
- D6 — **Roles.** `agent_type === "warboss-orchestrator"` → `orchestrator`; agent_type ending in `doer` (after an
  optional `plugin:` prefix) → `doer`; ending in `runner` → `runner`; no agent_type → `doer` (manual `add` /
  legacy rows); any other agent_type → `other`. Only `doer` rows enter the tier split, LOW-share, verdict board,
  `advise`, and `annotate latest`. The do band of decide:do = doer + runner + other, shown broken down.
- D7 — **Dollars lead.** Board headlines (share by tier, HIGH share, decide:do, decide cost per green) are in
  dollars. Tokens are still shown, split `fresh` (input + output + cache writes) vs `cache_read`, and are never
  labelled as cost.
- D8 — **Malformed ledger lines** are skipped and counted by both boards; a non-zero count marks totals partial.
  (Supersedes the `ledger.mjs exits 1` fiat in docs/decisions.md.)
- D9 — **Manual `add` blend** is derived, not hand-typed: `tiers.json.blend` holds `aliases` (alias → model id) and a
  token `mix`; blended $/M = Σ mix[class] × rate[class] for the alias's model. Mix is this repo's measured doer mix.
- D10 — **One meter path.** The project `.claude/settings.json` Stop/SubagentStop hooks that wrote
  `runs/dev-cost-ledger.jsonl` are removed; the plugin meters are the only automatic meters in this repo.
- D11 — **Harness prices carry cache rates.** `ModelSpec` gains `cacheReadPerMTok` and `cacheWritePerMTok`;
  `cost.ts` uses them instead of fixed 0.1x / 1.25x. A test pins `TIERS` rates equal to `tiers.json` for the same ids.

## Acceptance criteria

Core (`plugins/warboss-horde/scripts/cost-core.mjs`, tested in `test/cost-core.test.mjs`):

1. AC1 — An exact row (class columns + `cache_creation_1h`) prices to the hand-computed sheet value; `low === high`,
   kind `exact`; its stored `est_usd` is ignored even when different.
2. AC2 — A legacy row (writes, no `cache_creation_1h`) gives low = writes at 5m rate, high = at 1h rate; kind `approx`.
3. AC3 — `buckets.above` tokens on Haiku 5.5 are priced at the above rates; base tokens at base rates.
4. AC4 — `buckets.fast` tokens on Opus 5.5 are priced at 2x every class; on a model without `fast_multiplier` the row
   is `unpriced`.
5. AC5 — `web_search_requests: 3` adds $0.03.
6. AC6 — A row without class columns but numeric `est_usd` → kind `blended`, that value; neither → `unpriced`.
7. AC7 — A model with no price entry → `unpriced`.
8. AC8 — `roleOf` returns each of the five D6 outcomes, including `warboss-horde:doer`, `doer`, `runner`,
   `general-purpose`, `web-fetch`, missing agent_type.
9. AC9 — `parseLedgerText` keeps the last row per `(agent_id, model)`, never merges rows without `agent_id`, drops
   `<synthetic>`-model rows, skips and counts malformed lines.
10. AC10 — `sumUsd` over a mixed set returns low/high sums plus counts of `unpriced`, `approx`, `blended`;
    `fmtUsd` renders exact as `$x`, a range as `$lo–$hi`, and any unpriced as partial.
11. AC11 — `sumTranscript` dedupes by message id (last line wins), skips `<synthetic>`, fills `buckets.above` /
    `buckets.fast` per D2, counts `web_search_requests`, and its per-message `usd` equals `rowUsd` of the row it
    produces (log-time and read-time agree).

Price table (`plugins/warboss-horde/test/pricing.test.mjs`):

12. AC12 — `tiers.json` prices Fable 5.2 and Mythos 5.2 at 8 / 40 / 0.2 / 10 / 16, and carries `fast_multiplier: 2`
    on exactly Fable 5.2, Mythos 5.2, Opus 5.5, Opus 5.
13. AC13 — `blendedUsdPerM` returns Σ mix × rate for `haiku` / `sonnet` / `opus` (hand-computed 0.03275 / 0.569 /
    1.138 $/M), accepts a full model id, and returns null for an unknown model or missing `blend`; `ledger.mjs add`
    stores `tokens / 1e6 × blendedUsdPerM`.

Meters (`meter-orchestrator.test.mjs`, `meter-subagent.test.mjs`, `pricing.test.mjs`):

14. AC14 — Both meters write `buckets`, `web_search_requests` and `cache_creation_1h`, and their `est_usd` equals
    core `rowUsd(row).low`.

Boards (`ledger-summary.test.mjs`, `ledger-advise` cases, `dashboard.test.mjs`):

15. AC15 — `summary`: a `general-purpose` row is absent from the tier split, LOW-share and verdict board and shows
    on an `other subagents` line; a runner row likewise on the runner line.
16. AC16 — `summary`: when either side of decide:do has an unpriced row, the ratio line says it is withheld and how
    many rows are unpriced; with an approx row the ratio is printed as a range.
17. AC17 — `summary`: dollars by tier with `$%`; a token table with `fresh` and `cache_read` columns; the phrase
    "real cost" no longer appears next to tokens.
18. AC18 — `summary`: stored `est_usd` that disagrees with the current table does not change the printed total.
19. AC19 — `summary` and `advise` skip a malformed line, print `malformed lines skipped: 1`, and exit 0.
20. AC20 — `annotate latest` ignores `other` rows (a newer `general-purpose` row does not steal the verdict).
21. AC21 — `advise` per-tier `$/disp` uses read-time pricing and marks a tier with an unpriced row as partial.
22. AC22 — dashboard: runner and `other` rows are excluded from the doer tier chart; per-task dollars mark unpriced
    rows; `<synthetic>` rows are dropped; dollars are read-time priced.

Harness (`test/cost.test.ts`, `test/models.test.ts`):

23. AC23 — `costBreakdown` uses the model's own cache rates (an Opus 5.5-shaped spec at 0.05x read prices correctly).
24. AC24 — Every `TIERS` entry's input / output / cache-read / cache-write rates equal `tiers.json` pricing for that id.

Wiring:

25. AC25 — `.claude/settings.json` has no hook invoking `src/hooks/record-cost.ts` (checked by a test reading the file).

## Verifies-with

- Tests: `plugins/warboss-horde/test/cost-core.test.mjs` (AC1–AC11, AC13), `pricing.test.mjs` (AC12, AC14),
  `ledger-summary.test.mjs` (AC15–AC20), `ledger-advise.test.mjs` (AC21), `dashboard.test.mjs` (AC22),
  `test/cost.test.ts` (AC23), `test/models.test.ts` (AC24–AC25).
- Comparison artifact: `.warboss-horde/out/board-before.txt` vs `board-after.txt` on the same ledger.
- Falsifies: n/a — instrument correctness.
