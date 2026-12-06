# Slice: meters-on-core

Forks: all `intent` (specs/cost-ledger.spec.md D2, AC14). No `fiat`.

Edit exactly two files: `plugins/warboss-horde/scripts/meter-orchestrator.mjs` and
`plugins/warboss-horde/scripts/meter-subagent.mjs`. Do not touch `cost-core.mjs` or any test.

In BOTH files:

1. Delete the local `tierForModel` and `sumByModel` functions and the `import { priceForModel, messageUsd } from
   './pricing.mjs'` line. Add `import { sumTranscript, tierForModel } from './cost-core.mjs';`.
2. Where the file called `sumByModel(file, pricing)`: read the file text yourself (`fs.readFileSync(file, 'utf8')`;
   on a read error treat it as an empty map, exactly as before), then `const byModel = sumTranscript(text, tiers);`
   where `tiers` is the whole loaded tiers.json object (the `loadTiers()` result). The `pricing` local becomes unused:
   remove it.
3. Each entry `u` of the map now has: `input, output, cache_read, cache_creation, cache_creation_1h,
   web_search_requests, usd`, and optionally `buckets`. Build the ledger line exactly as today, then:
   - after `cache_creation_1h: u.cache_creation_1h,` add `web_search_requests: u.web_search_requests,`
   - then `...(u.buckets ? { buckets: u.buckets } : {}),`
   - `est_usd` stays `u.usd === null ? null : Number(u.usd.toFixed(6))`.
   `tokens` stays `u.input + u.output + u.cache_read + u.cache_creation`.
4. Update the header comment of each file: one sentence saying pricing and transcript summing live in
   `cost-core.mjs`, and that boards re-price rows at read time from the token columns, so `est_usd` is a log-time
   snapshot only.

Keep everything else (hook payload handling, parent/subagent resolution, dedup against the ledger, exit-0
invariant) byte-for-byte.

Done when `plugins/warboss-horde/test/pricing.test.mjs`, `meter-orchestrator.test.mjs`, `meter-subagent.test.mjs`
pass. You cannot run them; the WARBOSS will.
