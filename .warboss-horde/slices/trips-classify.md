# Slice: trips-classify

Forks: all `intent` (from the owner's "one trip to the store" ruling), except F1, which is `fiat` (priority order for mixed calls).

## Goal

Count how many orchestrator API calls ("turns") in each kept experiment transcript are spent exploring code (going to the store), and how many of those happen AFTER the contract was first written (a second trip).

## Files to create (touch nothing else)

- `experiments/orchestrator/trips.mjs`
- `experiments/orchestrator/trips.test.mjs`

Style: copy `experiments/orchestrator/report.mjs`. That means ESM, `node:` imports, a header comment with the usage line, and no dependencies.

## Input format

The input is a Claude Code session JSONL. Each line is one JSON record. An API call is an assistant message: `rec.message.role === 'assistant'` with an object `rec.message.usage`. One API call can be split across SEVERAL records that share the same `rec.message.id`. Group them by `message.id` (or by `rec.uuid` when `id` is missing), keep first-seen order, and union their `tool_use` blocks. Skip:
- unparseable lines,
- records without `message.usage`,
- records whose `message.model` starts with `<` (synthetic).

`message.content` is an array of blocks. A tool call is `{type:'tool_use', name, input}`.

## Path rules

Normalize `\` to `/` first. A path is HORDE if it matches `/(^|\/)\.warboss-horde\//`. It is SLICES if it matches `/(^|\/)\.warboss-horde\/slices\//`. The path comes from:
- `input.file_path` for Read / Write / Edit,
- `input.path` for Grep / Glob.

A missing path is NOT horde.

## Tool-use class

- `explore`: Read, Grep or Glob on a non-HORDE path.
- `horde`: Read, Grep or Glob on a HORDE path.
- `author`: Write or Edit on a SLICES path.
- `build`: Write or Edit on any other path.
- `dispatch`: `Agent` or `Task`.
- `ops`: `Bash`.
- `setup`: `Skill` or `ToolSearch`.
- `other`: any other tool name.

A call with no `tool_use` blocks is `text`.

**F1 (fiat), call class when a call has several tool_uses:** take the highest by this priority: `dispatch > author > build > explore > horde > ops > setup > other`.

## Exports (pure, no fs)

1. `classifyCalls(text: string) -> Array<{ id: string, cls: string }>`, one entry per API call, in order.
2. `tripSummary(classes: string[]) -> { calls, byCls, firstAuthor, preTrips, lateTrips }`:
   - `calls` is the array length.
   - `byCls` is an object mapping class to count. Include only classes that occur.
   - `firstAuthor` is the index of the first `'author'`, or `null` if there is none.
   - `preTrips` is the count of `'explore'` before `firstAuthor` (if `firstAuthor` is null, it is all `'explore'`).
   - `lateTrips` is the count of `'explore'` after `firstAuthor` (0 if null).

## CLI (when run directly; guard with `import.meta.url === pathToFileURL(process.argv[1]).href`)

1. Read `results.jsonl` beside the script (same parsing as report.mjs). For each row with an existing `runs/<id>/orchestrator.jsonl`, compute `tripSummary(classifyCalls(text).map(c => c.cls))`.
2. Write `trips.md` beside the script and print it to stdout.
3. Content of `trips.md`:
   - Title `# Orchestrator trips`.
   - A `## By arm` table with columns `| arm | runs | calls | explore | preTrips | lateTrips | author | dispatch | horde | ops |`. Each value is the mean over that arm's runs, formatted with `toFixed(2)`, except `runs`, which is an integer. Arms appear in first-seen order.
   - A `## Runs` table with columns `| id | arm | task | green | calls | explore | preTrips | lateTrips | firstAuthor |`. Show `firstAuthor` as `-` when null.

## Acceptance (write each as a `node:test` case in trips.test.mjs; build fixtures with a helper `rec(id, blocks, extra)` that returns a JSON line `{"message":{"id":id,"role":"assistant","model":"claude-opus-x","usage":{"input_tokens":1},"content":blocks}, ...extra}`)

1. A Read of `src/a.ts` gives `[{id:'m1',cls:'explore'}]`.
2. Two records with the same id `m1`, the first a Read of `src/a.ts` and the second an Agent call, give ONE call `[{id:'m1',cls:'dispatch'}]`. This kills the "one record = one turn" misreading.
3. A Write of `.warboss-horde/slices/x.md` gives `author`. A Write of `src/x.ts` gives `build`. An Edit of `C:\r\.warboss-horde\slices\x.md` (backslashes) gives `author`.
4. A Read of `.warboss-horde/out/r.txt` gives `horde`. A Grep with no `path` gives `explore`. A Glob with path `C:\w\.warboss-horde` (no trailing slash) gives `explore`, because the HORDE regex needs a trailing slash after `.warboss-horde`. This is literal by design.
5. A text-only block `[{type:'text',text:'hi'}]` gives `text`. A Bash call gives `ops`. A Skill call gives `setup`. A tool named `Foo` gives `other`.
6. One call holding both a Read of `src/a.ts` and a Write of `.warboss-horde/slices/s.md` gives `author` (F1).
7. These lines produce no calls:
   - a record with model `<synthetic>`,
   - a record without usage,
   - the line `not json`,
   - a `{"message":{"role":"user","content":"x"}}` record.

   So the input of those four lines plus one valid Read call has length 1.
8. `tripSummary(['setup','explore','explore','author','explore','dispatch'])` deep-equals `{calls:6, byCls:{setup:1,explore:3,author:1,dispatch:1}, firstAuthor:3, preTrips:2, lateTrips:1}`.
9. `tripSummary(['explore','explore','dispatch'])` deep-equals `{calls:3, byCls:{explore:2,dispatch:1}, firstAuthor:null, preTrips:2, lateTrips:0}`.
10. `tripSummary([])` deep-equals `{calls:0, byCls:{}, firstAuthor:null, preTrips:0, lateTrips:0}`.

Tests must import `classifyCalls` and `tripSummary` from `./trips.mjs`. Tests must not touch the filesystem.
