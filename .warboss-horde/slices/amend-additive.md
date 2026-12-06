# Slice: amend-additive

Forks: none open. All behavior is decided by `specs/warboss-decomposition.spec.md` rev 7 (stage 5 "Additive-only" paragraph + AC19). Read those two passages first; they are the contract.

## Files to edit (touch nothing else)

- `src/warboss.ts`
- `test/warboss.test.ts`

## Code change (`src/warboss.ts`)

1. Add `import { isDeepStrictEqual } from "node:util";` at the top.
2. Add a pure helper near `AUDIT_UNAVAILABLE_SENTINEL`:

   ```ts
   // rev 7 (AC19): amend may only add. Returns null when `after` keeps every pre-amend fact,
   // else the exact sentinel string for the first violation.
   function amendTamper(before: readonly RequirementDraft[], after: readonly RequirementDraft[]): string | null
   ```

   - If `before.map(d => d.id)` and `after.map(d => d.id)` differ in length or at any index, return
     `"<amend-rejected>: amend output changed the requirement list"`.
   - Else, for each index `i` in order, compare `before[i]` with `after[i]`. Check fields in this order and return on the first failure:
     `requirement` (`!==`), `entry` (`!==`), `signature` (`!==`),
     `examples` (fails if some example `b` of `before[i].examples` has no `a` in `after[i].examples` with `isDeepStrictEqual(a, b)`),
     `resolutions` (same rule over `resolutions`).
     Return `` `<amend-rejected>: amend output changed pre-amend content of '${id}' (${field})` ``.
   - Else return `null`.
3. In `decompose`, stage 5, the branch at the line `drafts = validateDrafts(amendedItems, maxRequirements);`:
   - Keep `validateDrafts(...)` first, so its throw still propagates (AC6 / AC19j). Store its result in a local `const validated`.
   - `const tamper = amendTamper(drafts, validated);`
   - If `tamper !== null`: do NOT reassign `drafts`; set `remainingAuditGaps = [...amendableGaps.map((g) => \`${g.id}: ${g.gap}\`), tamper];` and skip the pinned-credit computation.
   - Else: `drafts = validated;` then the existing `unaddressed` computation, unchanged.
   - Nothing else in `decompose` changes. Escalations are built from `drafts` after the freeze, so a rejected amend keeps the pre-amend fiat escalations automatically.

## Tests (`test/warboss.test.ts`)

Append after the test `"amend: correct mapping clears the gap"`. Reuse `scriptedClient`, `makeAgent`, `AMEND_GAP_TEXT`, `AMEND_GAP_RESPONSE`. Name every test starting with `AC19 —`.

Fixture: a pre-amend draft like `AMEND_ORIG_DRAFT_JSON` but with
`resolutions: [{ point: "bare numeric input", chosen: "throws", basis: "fiat" }]`. Call it `AC19_ORIG`.
The fiat escalation string is `"dur-parse: fiat — bare numeric input → throws"`.

Build each amend output from a deep copy of `AC19_ORIG` (`JSON.parse(JSON.stringify(...))`), push
`{ name: "zero", input: ["0s"], expected: 0 }` onto `examples`, apply the tamper, then wrap as
`{ requirements, pinned: [{ id: "dur-parse", gap: AMEND_GAP_TEXT, examples: ["zero"] }] }`, fenced as ```` ```json ```` like the existing amend tests. Script: decompose reply, `AMEND_GAP_RESPONSE`, amend reply.

A helper `assertRejected(draft, sentinel)` checks, for the rejected cases:
- `draft.contracts[0].examples` deep-equals the pre-amend examples (`basic`, `invalid`; no `zero`),
- `draft.auditGaps` deep-equals `[\`dur-parse: ${AMEND_GAP_TEXT}\`, sentinel]`,
- `draft.escalations` includes the fiat escalation string.

Cases (one `test` each, or one test per letter group — your choice, but every letter must be asserted):

- (a) `examples[0].expected = 9999` → sentinel `<amend-rejected>: amend output changed pre-amend content of 'dur-parse' (examples)`.
- (b) remove the `basic` example → same `(examples)` sentinel.
- (c) `requirement = "Parse a duration string, loosely."` → `(requirement)`.
- (d) `entry = "parseDur"` → `(entry)`.
- (e) `signature = "(s: string) => bigint"` → `(signature)`.
- (f) `resolutions = []` → `(resolutions)`; also assert `draft.escalations` deep-equals `["dur-parse: fiat — bare numeric input → throws"]`.
- (g) push a second valid requirement `{ id: "dur-extra", requirement: "Extra.", entry: "durExtra", signature: "(x: number) => number", examples: [{ name: "ok", input: [1], expected: 1 }, { name: "bad", input: [-1], expected: "<throws>", throws: true }], resolutions: [] }` → `<amend-rejected>: amend output changed the requirement list`.
- (h) pre-amend draft has two requirements (`AC19_ORIG`'s requirement + the `dur-extra` requirement above); amend output keeps only `dur-parse` (with `zero` added) → list sentinel. For this case assert `draft.contracts.length === 2` and the list-sentinel `auditGaps` only (the `assertRejected` example check applies to `contracts[0]`).
- (i) accepted: add `zero`, add resolution `{ point: "zero input", chosen: "returns 0", basis: "intent" }`, and reverse the order of the pre-amend examples → `draft.auditGaps` deep-equals `[]`; `draft.contracts[0].examples` contains `zero`; escalations still include the fiat string.
- (j) amend output removes the `invalid` (throws) example AND changes `requirement` → `assert.rejects` with a message that names `dur-parse` and mentions `throws` or `mandate` (copy the AC6 predicate).

Also update the file's first-line comment from `AC1–AC17` / `rev 4` to `AC1–AC19` / `rev 7`.

## Done when

`npx tsx --test test/warboss.test.ts` and `npm run typecheck` are green — the WARBOSS runs both. Existing tests must stay unchanged and green.
