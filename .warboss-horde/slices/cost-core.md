# Slice: cost-core

Forks: all `intent` (decided in `specs/cost-ledger.spec.md` D1–D9). No `fiat`.

## Deliverable

Create ONE new file: `plugins/warboss-horde/scripts/cost-core.mjs` (ESM, no dependencies beyond `node:` builtins
and `./pricing.mjs`). Touch no other file.

The acceptance tests are `plugins/warboss-horde/test/cost-core.test.mjs`. Read it fully; every number in it is the
expected value. Read `specs/cost-ledger.spec.md` (Decisions D1–D9) and `plugins/warboss-horde/tiers.json` (shape of
`pricing`, `fast_multiplier`, `web_search_usd_per_request`, `blend`, `ladder`). Reuse `priceForModel`, `ratesFor`
from `./pricing.mjs` — do not re-implement model-id matching.

## Exports (exact names and shapes)

`CLASS_KEYS = ['input', 'output', 'cache_read', 'cache_creation', 'cache_creation_1h']`

`rowUsd(row, tiers) -> { low: number|null, high: number|null, kind: 'exact'|'approx'|'blended'|'unpriced' }`
- Row "has class columns" iff `typeof row.input === 'number'`.
- With class columns: `price = priceForModel(tiers.pricing, row.model)`; null price → unpriced.
  - Buckets: `row.buckets?.above`, `row.buckets?.fast` (each holds the five CLASS_KEYS; missing key = 0).
    Base bucket = row totals minus above minus fast, per key.
  - Rates per bucket: base → price's base rates; above → `{...price, ...price.above}` (if a non-zero above bucket
    exists but `price.above` is missing → unpriced); fast → every one of input, output, cache_read, cache_write,
    cache_write_1h multiplied by `price.fast_multiplier` (non-zero fast bucket with no numeric fast_multiplier →
    unpriced). A rate field that is not a finite number → unpriced.
  - Bucket cost ($/MTok ÷ 1e6): `input*input + output*output + cache_read*cache_read + (cache_creation -
    cache_creation_1h)*cache_write + cache_creation_1h*cache_write_1h`.
  - Legacy: if `row.cache_creation_1h === undefined` and `row.cache_creation > 0` → kind `approx`; low prices every
    write at `cache_write`, high prices every write at `cache_write_1h`. If `cache_creation_1h` is undefined and there
    are no writes → `exact`. Legacy rows have no buckets.
  - Add `(row.web_search_requests || 0) * tiers.web_search_usd_per_request` (missing config → treat as 0) to low and high.
- Without class columns: numeric `row.est_usd` → `{ low: est_usd, high: est_usd, kind: 'blended' }`; else unpriced.
- Unpriced → `{ low: null, high: null, kind: 'unpriced' }`.

`roleOf(row) -> 'orchestrator'|'doer'|'runner'|'other'` per spec D6: `warboss-orchestrator` exact; after stripping an
optional `<plugin>:` prefix, name exactly `doer` → doer, exactly `runner` → runner; missing/empty agent_type → doer;
anything else → other. (`doer-helper` → other.)

`tierForModel(ladder, model)` — copy the existing function verbatim from `plugins/warboss-horde/scripts/ledger.mjs`
lines 91–110 (same semantics). `tierOf(row, ladder) -> row.tier || tierForModel(ladder, row.model) || 'untiered'`.

`parseLedgerText(text) -> { rows, malformed }` — split on `/\r?\n/`, skip blank lines, `JSON.parse` each (a throw or a
non-object result → `malformed += 1`, skip), drop rows whose `model` is a string starting with `<`, then dedup:
rows with `agent_id` keep only the LAST row per `` `${agent_id}::${model}` `` at the position of the FIRST
occurrence; rows without `agent_id` are never merged.

`sumUsd(rows, tiers) -> { low, high, n, unpriced, approx, blended }` — low/high sum only priced rows (0 when none).

`fmtUsd(sum, digits = 4) -> string` — `$${low.toFixed(digits)}` when low === high (compare after toFixed), else
`$${lo}–$${hi}` (EN DASH U+2013); if `sum.unpriced > 0` append ` (partial: ${n} unpriced)`.

`sumTranscript(text, tiers) -> Map<model, { input, output, cache_read, cache_creation, cache_creation_1h,
web_search_requests, buckets?, usd }>`
- Per line: parse (skip failures); `msg = rec.message || rec`; keep only `msg.role === 'assistant'` with `msg.usage`;
  model = `msg.model || 'unknown'`; skip a model starting with `<`. Key by `msg.id || rec.uuid`; LAST line per key wins.
- Per kept message, classes: input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
  `usage.cache_creation?.ephemeral_1h_input_tokens` (missing = 0). Searches: `usage.server_tool_use?.web_search_requests`.
- Bucket of a message: `usage.speed === 'fast'` → fast; else if `price.above` exists and prompt
  (input + cache_read + cache_creation) > `price.above.prompt_tokens` → above; else base.
- Accumulate totals per model; accumulate per-bucket class totals for above/fast. Emit `buckets` only with the
  non-empty bucket keys; omit `buckets` entirely when both are empty.
- `usd`: per message, the same pricing as `rowUsd` applied to a one-message row of that bucket (exact 1h known), plus
  searches; summed; any unpriced message makes the model's `usd` null. The test requires
  `rowUsd({model, ...entry}).low === entry.usd` — build both from the same helper so they cannot disagree.

`blendedUsdPerM(tiers, model) -> number|null` — model id = `tiers.blend?.aliases?.[model] ?? model`;
`price = priceForModel(tiers.pricing, id)`; no `tiers.blend?.mix` or no price → null; else
`Σ mix[k] * price[k]` over k in input, output, cache_read, cache_write (missing mix key = 0).

## Done when

`plugins/warboss-horde/test/cost-core.test.mjs` passes in full. You cannot run it; the WARBOSS will. If any test
expectation contradicts this contract, do not guess: stop and report `// UNDECIDED:` with the test name.
