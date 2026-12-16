// Shared directory walk for warboss-horde. Finds every `.warboss-horde`
// directory under a root. `dashboard.mjs` and `ledger.mjs runs --root` both use
// this, so they agree on which projects exist.

import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'worktrees']);

// Walk `root` for every `.warboss-horde` directory (returned whether or not it
// holds a ledger). `dir` is the directory that contains it; `project` is that
// directory relative to root with '/' separators ('.' for root itself).
export function discoverHordes(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.name === '.warboss-horde') {
        const rel = path.relative(root, dir) || '.';
        found.push({
          project: rel.split(path.sep).join('/'),
          dir,
          hordeDir: full,
        });
        continue; // don't descend into .warboss-horde
      }
      walk(full);
    }
  };
  walk(root);
  return found.sort((a, b) => (a.project === '.' ? -1 : b.project === '.' ? 1 : a.project.localeCompare(b.project)));
}
