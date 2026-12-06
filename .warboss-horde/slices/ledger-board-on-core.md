# Slice: ledger-board-on-core

Forks: all `intent` (specs/cost-ledger.spec.md D1, D3, D6–D9, AC13, AC15–AC21). No `fiat`.

Edit exactly one file: `plugins/warboss-horde/scripts/ledger.mjs`. Acceptance tests:
`plugins/warboss-horde/test/ledger-summary.test.mjs` (read it fully — the regexes there are the output contract) plus
the existing `ledger-annotate.test.mjs` and `ledger-owner.test.mjs`, which must keep passing unchanged.

Import from `./cost-core.mjs`: `rowUsd, roleOf, tierForModel, tierOf, parseLedgerText, sumUsd, fmtUsd,
blendedUsdPerM`. Delete the local `tierForModel`, `priceFor`, `estUsd`, `loadPrices`. Replace `loadPrices` +
`loadLadder` with `loadTiers(args)` returning the whole tiers.json object (`{}` on error); ladder =
`Array.isArray(tiers.ladder) ? tiers.ladder : []`. Read core's source for exact signatures.

## add
`est_usd`: `const p = blendedUsdPerM(tiers, rec.model); p === null ? null : Number(((rec.tokens / 1e6) * p).toFixed(6))`.
Output line unchanged.

## annotate latest
Candidate rows: parsed rows with `agent_id` and `roleOf(r) === 'doer'` (replaces the two agent_type checks). Skip
unparseable lines as today. Everything else unchanged.

## loadRows(args)
Read file (missing → `die('no ledger at ...')` as today). `const { rows, malformed } = parseLedgerText(text)`. If
`rows.length === 0` → `die('ledger empty at ...')`. Return `{ rows, malformed }`. Callers print, right after their
header line when `malformed > 0`: `⚠ malformed lines skipped: ${malformed} — totals are partial`.

## summary — print these sections in this order (2-space indents where shown; `S(rows)` = `sumUsd(rows, tiers)`)

1. `warboss-horde ledger — ${file}` / `${rows.length} rows` / malformed line if any.
2. Blank line, `spend by model (API-equivalent $, priced now from tiers.json)`, header
   `pad('model',26) padl('rows',6) padl('fresh_tok',14) padl('cache_read_tok',16)  usd`; one line per model
   (first-seen order): fresh = Σ(input+output+cache_creation) for rows with class columns (`typeof r.input ===
   'number'`), else Σ tokens; cache_read = Σ cache_read (0 when absent); usd = `fmtUsd(S(modelRows))`. Then a
   `TOTAL` line, same columns, over all rows. Then notes, each only when its count > 0 (counts from `S(rows)`):
   - `≈ ${approx} row(s) predate the 1h cache-write split; shown as a 5m–1h range.`
   - `~ ${blended} row(s) priced with the manual blend (tiers.json blend).`
   - `⚠ ${unpriced} row(s) unpriced — no tiers.json price for: ${unique models of unpriced rows joined ', '}`
   Then always: `$ is API-equivalent list price, not subscription cash. fresh = input + output + cache writes;
   cache_read is billed at 2.5–10% of the input rate.`
3. Blank line, `spend by tier (all rows)`, header `pad('tier',12) padl('$%',8)  usd`; tiers via `tierOf(r, ladder)`,
   ordered LOW, MID, HIGH, then others, then `untiered`. Share bounds for tier t (T = S(tRows), A = S(all rows),
   rest bounds = A minus T): `lo = T.low / (T.low + (A.high - T.high))`, `hi = T.high / (T.high + (A.low - T.low))`
   (0 when a denominator is 0). Render `pct(lo,hi)` = `${(100*lo).toFixed(0)}%` when both round equal, else
   `${(100*lo).toFixed(0)}–${(100*hi).toFixed(0)}%`. Then `HIGH share of spend: ${pct}` (HIGH bounds, `0%` when no
   HIGH rows). Then, if any row is untiered:
   `⚠ untiered: ${unique untiered models joined ', '} — not on the tiers.json ladder; add each as a rung.`
4. Doer band — `doerRows = rows.filter(r => roleOf(r) === 'doer')`. If non-empty: blank line,
   `tier split (doer dispatches — the "do" band)`, header `pad('tier',12) padl('dispatches',12) padl('disp%',8)  usd`,
   lines per tier (same order), then the existing LOW-share line (unchanged wording and ⚠ rule).
   If runner rows: `runner band (verify/ops execution): ${n} dispatches, ${fmtUsd(S(runnerRows))}`.
   If other rows: `other subagents: ${n} dispatches, ${fmtUsd(S(otherRows))} (${unique agent_types sorted, ', '}) — not counted as doers`.
5. Blank line, `decide : do (API-equivalent $)`, with D = S(orchestrator rows), Do = S(all non-orchestrator rows):
   - `  decide (orchestrator): ${fmtUsd(D)}`
   - `  do: doer ${fmtUsd(S(doer))} + runner ${fmtUsd(S(runner))} + other ${fmtUsd(S(other))} = ${fmtUsd(Do)}`
   - no orchestrator rows → `  ⚠ no orchestrator rows — decide cost uncaptured (run with the Stop meter wired). Use /cost for the whole-session figure.`
   - else if `D.unpriced + Do.unpriced > 0` → `  ratio decide:do withheld — ${D.unpriced + Do.unpriced} unpriced row(s) (decide ${D.unpriced}, do ${Do.unpriced})`
   - else if `Do.low > 0` → lo = D.low / Do.high, hi = D.high / Do.low; `  ratio decide:do = ${x} : 1` where x is
     `lo.toFixed(2)` when equal to `hi.toFixed(2)`, else `${lo.toFixed(2)}–${hi.toFixed(2)}`.
   - greens = doer rows whose verdict is green. If orchestrator rows exist and greens > 0:
     D.unpriced > 0 → `  decide $ per green slice: withheld — decide side has ${D.unpriced} unpriced row(s)`;
     else `  decide $ per green slice: ${fmtUsd(D)} / ${greens} greens = ${fmtUsd({ low: D.low / greens, high: D.high / greens, unpriced: 0 })}`.
6. Verdict board — unchanged code, over `doerRows`.

Remove the old "tokens by tier", "HIGH (scarce-tier) tokens", "offload", "shadow_usd" and "decide productivity" output.

## advise
`doerRows` = role doer (die message unchanged when empty). Per tier: `S(tierRows)`; `usdPerDispatch = S.low /
dispatches`; `$/disp` cell = `$${(S.low/d).toFixed(4)}` plus `–$${(S.high/d).toFixed(4)}` when the two differ, plus
` (partial)` when `S.unpriced > 0`; `$/green` likewise from `usdPerDispatch * triesPerGreen` (low and high).
Retry-vs-lift comparison uses the low values. Print the malformed line after the header.

Done when the three test files above pass. You cannot run them; the WARBOSS will. If a test regex contradicts this
contract, report `// UNDECIDED:` with the test name instead of guessing.
