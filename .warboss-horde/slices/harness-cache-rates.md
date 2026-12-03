# Slice: harness-cache-rates

Forks: all `intent` (spec `specs/cost-ledger.spec.md` D11). No `fiat`.

Edit exactly two files: `src/models.ts`, `src/cost.ts`. Strict TypeScript, ESM, keep existing style.

1. `src/models.ts`, interface `ModelSpec`: add two OPTIONAL readonly fields after `outputPerMTok`, each with a doc comment:
   - `readonly cacheReadPerMTok?: number;` — USD per 1M cache-read tokens. When absent, cost.ts uses 0.1x input.
   - `readonly cacheWritePerMTok?: number;` — USD per 1M 5-minute cache-write tokens. When absent, 1.25x input.
2. `src/models.ts`, `TIERS`: add the two fields to each entry with these exact values:
   - LOW (`claude-haiku-4-5`): `cacheReadPerMTok: 0.1`, `cacheWritePerMTok: 1.25`
   - MID (`claude-sonnet-4-6`): `cacheReadPerMTok: 0.3`, `cacheWritePerMTok: 3.75`
   - HIGH (`claude-opus-4-8`): `cacheReadPerMTok: 0.5`, `cacheWritePerMTok: 6.25`
   Also change the header comment's "(cached 2026-06)" to "(re-checked 2026-12-03; tests pin these equal to
   plugins/warboss-horde/tiers.json)".
3. `src/cost.ts`, `costBreakdown`: compute
   - `cacheReadCost = (usage.cacheReadInputTokens ?? 0) * (model.cacheReadPerMTok ?? model.inputPerMTok * 0.1) / 1_000_000`
   - `cacheWriteCost = (usage.cacheCreationInputTokens ?? 0) * (model.cacheWritePerMTok ?? model.inputPerMTok * 1.25) / 1_000_000`
   Update the two doc comments on `CostBreakdown.cacheReadCost` / `cacheWriteCost` and on `Usage` cache fields to say
   "at the model's cache rate (default 0.1x / 1.25x input)". Change nothing else.

Done when `test/cost.test.ts` and `test/models.test.ts` pass and `npm run typecheck` is clean. You cannot run them; the
WARBOSS will.
