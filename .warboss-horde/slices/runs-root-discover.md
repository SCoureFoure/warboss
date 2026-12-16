# Slice: runs-root-discover

Extract the directory walk from `dashboard.mjs` into a shared module. Pure refactor for the dashboard: its output must not change.

Forks: all `intent`. No open questions.

## Files

- CREATE `plugins/warboss-horde/scripts/discover.mjs`
- EDIT `plugins/warboss-horde/scripts/dashboard.mjs` (only `SKIP_DIRS`, `discoverLedgers`, and the import block)

Touch nothing else. Another worker is editing `ledger.mjs` at the same time.

## discover.mjs

ESM, imports only `node:fs` and `node:path`, no top-level side effects. One export:

```js
export function discoverHordes(root)  // → [{ project, dir, hordeDir }]
```

One entry per directory named exactly `.warboss-horde` found under `root` (including directly in `root`):

- `dir` = the directory that contains `.warboss-horde`
- `hordeDir` = `path.join(dir, '.warboss-horde')`
- `project` = `path.relative(root, dir)` with `path.sep` replaced by `/`, or `'.'` when `dir` is `root`

Rules, same as the current `discoverLedgers` in `dashboard.mjs` (lines 52-88):

- Never enter `node_modules`, `.git`, `.worktrees`, `worktrees`.
- Never descend into a `.warboss-horde` directory.
- An unreadable directory is skipped silently. A missing `root` returns `[]`.
- Only `Dirent.isDirectory()` entries are walked (symlinks are not followed).
- Sort: `'.'` first, then `project.localeCompare`.
- Return EVERY `.warboss-horde` directory, even one with no `ledger.jsonl`. Filtering is the caller's job.

Start the file with a short comment: what it does and that `dashboard.mjs` and `ledger.mjs runs --root` share it.

## dashboard.mjs

- Delete the local `SKIP_DIRS` and the walk. Import `discoverHordes` from `./discover.mjs`.
- Keep `function discoverLedgers(root)` with its existing return shape `{ project, dir, ledgerFile, verdictsFile }`, now built from `discoverHordes(root)`: keep only entries whose `hordeDir/ledger.jsonl` exists (`fs.existsSync`), in the order returned.
- Keep the comment above it accurate. Change no other line. Keep `fs` and `path` imports (still used).

## Examples

| tree under root | `discoverHordes(root)` projects |
| --- | --- |
| `z/.warboss-horde/`, `a/b/.warboss-horde/` | `['a/b', 'z']` |
| `.warboss-horde/`, `a/.warboss-horde/` | `['.', 'a']` |
| `node_modules/p/.warboss-horde/` | `[]` |
| `z/.warboss-horde/out/.warboss-horde/` | `['z']` |
| `z/.warboss-horde/` with no ledger.jsonl inside | `['z']` (but `discoverLedgers` returns `[]`) |
