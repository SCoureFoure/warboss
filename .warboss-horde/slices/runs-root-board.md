# Slice: runs-root-board

Add `--root <dir>` to `ledger.mjs runs`: one merged run board over every repo under `<dir>`.

Fork tags: opt-in flag, no default root = `fiat` (surfaced to the owner by the WARBOSS). All others `intent`. No open questions for you.

## File

EDIT ONLY `plugins/warboss-horde/scripts/ledger.mjs`. Another worker is creating `plugins/warboss-horde/scripts/discover.mjs` at the same time. Do not create it. Import from it:

```js
import { discoverHordes } from './discover.mjs';
// discoverHordes(root) → [{ project, dir, hordeDir }], one per `.warboss-horde/` directory under root.
// project: path relative to root with '/' separators, '.' for root itself. hordeDir: absolute when root is absolute.
// Includes directories that hold neither a ledger nor a runs file.
```

## 1. parseArgs

Add `--root`. A missing value must be detectable: `else if (a === '--root') out.root = argv[++i] ?? '';`
So `args.root === undefined` means "flag not given".

## 2. Validation, before command dispatch

Write `function checkRoot(args, cmd)` and call it once at the bottom of the file, right after `const cmd = args._[0];`.
When `args.root === undefined` it does nothing. Otherwise call `die(...)` (exit 1, message contains the text `--root`) in this order:

1. `cmd !== 'runs'` → `--root is only valid with 'runs'`
2. `args.file`, `args.runs` or `args.verdicts` is given → `--root cannot be combined with --file, --runs or --verdicts`
3. `args.root === ''`, or the resolved path is missing or not a directory → `--root needs an existing directory`

`--json` and `--tiers` stay allowed with `--root`. Nothing is written to stdout on any refusal.

## 3. Split buildBoard

Today `buildBoard(args)` reads the three files through `runsPath(args)`, `ledgerPath(args)`, `verdictsPath(args)`. Split it into three functions, moving the existing logic without changing it:

- `repoBoard(files, tiers)` with `files = { runs, ledger, verdicts }` (absolute paths) → `{ runs, unattributed_rows }`.
  Same code as today for window attribution, verdict join, orchestrator delta and unattributed count, but reading `files.*`. A missing file is not an error (already true of the loaders).
- `byVersion(runs)` → the `by_version` array. Same code as today.
- `buildBoard(args)`:
  - `args.root === undefined`: `repoBoard` on today's three paths; return `{ runs, by_version: byVersion(runs), unattributed_rows }`. Output identical to today, and runs have NO `project` key.
  - otherwise: for each entry of `discoverHordes(path.resolve(args.root))`, call `repoBoard` with `runs.jsonl`, `ledger.jsonl`, `verdicts.jsonl` joined directly onto `entry.hordeDir`. Do NOT use `runsPath`/`ledgerPath`/`verdictsPath` here: they honour `WARBOSS_*` env vars, which must be ignored under `--root`.
    - Add `project: entry.project` to each run, placed right after `run_id`.
    - Concatenate all runs, then stable-sort by `started` ascending using plain string `<` / `>` compare (not localeCompare).
    - `by_version` = `byVersion(mergedSortedRuns)`, computed ONCE over the merged list, never per repo.
    - `unattributed_rows` = the sum over all repos, including repos that have a ledger and no runs file.

Critical: a ledger row is compared only with runs of its OWN repo. Never pool rows or runs before attribution. Example: run-a in repo `a` spans 01:00-09:00, run-b in repo `b` spans 03:00-05:00. A doer row in `b`'s ledger at 08:00 is unattributed. A doer row in `b`'s ledger at 04:00 counts for run-b only.

## 4. Human output (cmdRuns)

When a run has a `project`, print it in square brackets between run_id and task: `run-…  [b/c]  task  …`. When it has none, the line stays exactly as today. The empty-board text stays `no runs recorded`, exit 0.

## 5. Help text

- File header comment, usage list: add `//   node ledger.mjs runs --root <dir> [--json]  merged board of every repo under <dir>`.
- "Run options" comment: mention `--root <dir>` (only with `runs`; not with --file/--runs/--verdicts; ignores WARBOSS_* file overrides).
- Final usage `die` string: add `[--root <dir>]`.

Do not touch any other command. Match the existing code style (2-space indent, single quotes, short comments that say why).
