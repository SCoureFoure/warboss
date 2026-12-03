# Slice: dashboard-on-core

Forks: all `intent` (specs/cost-ledger.spec.md D1, D3, D6–D8, AC22). No `fiat`.

Edit exactly one file: `plugins/warboss-horde/scripts/dashboard.mjs`. Acceptance tests:
`plugins/warboss-horde/test/dashboard.test.mjs` — the whole file must pass, including the two `AC22` tests.

1. Import from `./cost-core.mjs`: `rowUsd, roleOf, tierOf, parseLedgerText, sumUsd, fmtUsd`. Delete local
   `tierForModel`, `isOrchestrator`. `parseLedger(file)` → read text (missing → `{ rows: [], malformed: 0 }`), return
   `parseLedgerText(text)`. `parseLedgerRaw` stays (burn chart), but must also skip `<`-prefixed models.
   Replace `loadLadder` with `loadTiers(args)` (whole tiers.json, `{}` on error); ladder from `tiers.ladder`.
   Update the header comment: the dashboard prices every row at read time from tiers.json via cost-core; stored
   `est_usd` is not read.
2. `aggregate(projects, tiers)`: classify each deduped row with `roleOf`. Collect, across all projects:
   - `rows` count, `malformed` sum, `roles` counts `{ orchestrator, doer, runner, other }` (all four keys always present),
   - `spend = sumUsd(allRows)`, `decide = sumUsd(orchestratorRows)`, `do = sumUsd(nonOrchestratorRows)`,
   - `doerTiers`: tier (`tierOf(r, ladder)`) → `{ dispatches, usd: sumUsd(tierDoerRows) }` over **doer rows only**
     (runner and other excluded) — this feeds the tier donut, LOW-share KPI and `doerDispatches`,
   - `tasks`: `r.task || r.slice || '(untitled)'` → `{ dispatches, usd: sumUsd(taskDoerRows), green, red }` over doer rows only,
   - `byModel`: model → `{ dispatches, tokens, usd: sumUsd(modelRows) }`,
   - `perProject`: `{ project, dispatches, tokens, usd: sumUsd(projectRows), green, red }`,
   - verdict counts over doer rows only; `series` points use `rowUsd(r, tiers).low ?? 0` per row.
   Keep `orchestratorSessions` as is.
3. Rendering: every dollar cell and KPI uses `fmtUsd(sum)` (so a partial total reads `... (partial: N unpriced)` and an
   approx total reads `$lo–$hi`). The `decide : do` KPI: if no orchestrator rows → existing fallback text; if
   `decide.unpriced + do.unpriced > 0` → `withheld`; else ratio `decide.low / do.high` .. `decide.high / do.low`
   rendered like ledger.mjs (`x.xx : 1` or `x.xx–y.yy : 1`). Rename the `est_usd` table headers to `usd`. Keep layout,
   CSS, escaping and charts otherwise unchanged.
4. New flag `--json`: instead of HTML, write to stdout (or `--out`) `JSON.stringify(result, null, 2)` where
   `result = { projects, rows, malformed, roles, spend, decide, do, doerTiers, tasks }` — `doerTiers` and `tasks` as
   plain objects (from the Maps), `projects` = number of ledgers. The stderr summary line stays
   `dashboard: wrote ... (${n} project(s), ${rows} dispatches)` for HTML; for `--json` to stdout print nothing to stderr.

Done when `dashboard.test.mjs` passes in full. You cannot run it; the WARBOSS will. If a test contradicts this
contract, report `// UNDECIDED:` with the test name instead of guessing.
