// Orchestrator trips: per kept run, counts the orchestrator API calls spent exploring code ("going to the store")
// and how many of those happen after the contract was first written (a second trip).
// Usage: node trips.mjs   -> writes trips.md next to this file and prints it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HORDE = /(^|\/)\.warboss-horde\//;
const SLICES = /(^|\/)\.warboss-horde\/slices\//;
// F1 (fiat): when one call holds several tool_uses, the highest class in this order wins.
const PRIORITY = ['dispatch', 'author', 'build', 'explore', 'horde', 'ops', 'setup', 'other'];

const pathOf = (name, input) => {
  const raw = ['Read', 'Write', 'Edit'].includes(name) ? input?.file_path
    : ['Grep', 'Glob'].includes(name) ? input?.path
      : undefined;
  return typeof raw === 'string' ? raw.replace(/\\/g, '/') : undefined;
};

const toolClass = (block) => {
  const name = block.name;
  const p = pathOf(name, block.input);
  if (name === 'Read' || name === 'Grep' || name === 'Glob') return p !== undefined && HORDE.test(p) ? 'horde' : 'explore';
  if (name === 'Write' || name === 'Edit') return p !== undefined && SLICES.test(p) ? 'author' : 'build';
  if (name === 'Agent' || name === 'Task') return 'dispatch';
  if (name === 'Bash') return 'ops';
  if (name === 'Skill' || name === 'ToolSearch') return 'setup';
  return 'other';
};

const callClass = (toolUses) => {
  if (toolUses.length === 0) return 'text';
  let best = null;
  for (const b of toolUses) {
    const c = toolClass(b);
    if (best === null || PRIORITY.indexOf(c) < PRIORITY.indexOf(best)) best = c;
  }
  return best;
};

// Pure: one entry per API call, in first-seen order. Records are grouped by message.id so that one API call
// split across several records counts once.
export function classifyCalls(text) {
  const groups = new Map();
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let rec;
    try { rec = JSON.parse(line); } catch { return; }
    const msg = rec?.message;
    if (!msg || msg.role !== 'assistant' || typeof msg.usage !== 'object' || msg.usage === null) return;
    if (typeof msg.model === 'string' && msg.model.startsWith('<')) return;
    // UNDECIDED: spec says group by message.id, or by rec.uuid when id is missing; it does not say what to do when both are missing. Using a per-line key.
    const key = typeof msg.id === 'string' && msg.id ? msg.id
      : typeof rec.uuid === 'string' && rec.uuid ? rec.uuid
        : `line:${i}`;
    if (!groups.has(key)) groups.set(key, []);
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    for (const b of blocks) if (b?.type === 'tool_use') groups.get(key).push(b);
  });
  return [...groups].map(([id, toolUses]) => ({ id, cls: callClass(toolUses) }));
}

// Pure: counts per class; explore calls before / after the first author call.
export function tripSummary(classes) {
  const byCls = {};
  for (const c of classes) byCls[c] = (byCls[c] || 0) + 1;
  const fa = classes.indexOf('author');
  const firstAuthor = fa === -1 ? null : fa;
  const preTrips = classes.slice(0, firstAuthor ?? classes.length).filter((c) => c === 'explore').length;
  const lateTrips = firstAuthor === null ? 0 : classes.slice(firstAuthor + 1).filter((c) => c === 'explore').length;
  return { calls: classes.length, byCls, firstAuthor, preTrips, lateTrips };
}

const here = path.dirname(fileURLToPath(import.meta.url));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const flat = (r) => ({
  calls: r.calls,
  explore: r.byCls.explore || 0,
  preTrips: r.preTrips,
  lateTrips: r.lateTrips,
  author: r.byCls.author || 0,
  dispatch: r.byCls.dispatch || 0,
  horde: r.byCls.horde || 0,
  ops: r.byCls.ops || 0,
});

function main() {
  const rows = fs.readFileSync(path.join(here, 'results.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const runs = [];
  for (const r of rows) {
    const of = path.join(here, 'runs', r.id, 'orchestrator.jsonl');
    if (!fs.existsSync(of)) continue;
    const s = tripSummary(classifyCalls(fs.readFileSync(of, 'utf8')).map((c) => c.cls));
    runs.push({ id: r.id, arm: r.arm, task: r.task, green: r.green, ...s });
  }
  const arms = [...new Set(runs.map((r) => r.arm))];
  const L = ['# Orchestrator trips', '', '## By arm', '',
    '| arm | runs | calls | explore | preTrips | lateTrips | author | dispatch | horde | ops |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const a of arms) {
    const rs = runs.filter((r) => r.arm === a).map(flat);
    const m = (k) => f2(mean(rs.map((x) => x[k])));
    L.push(`| ${a} | ${rs.length} | ${m('calls')} | ${m('explore')} | ${m('preTrips')} | ${m('lateTrips')} | ${m('author')} | ${m('dispatch')} | ${m('horde')} | ${m('ops')} |`);
  }
  L.push('', '## Runs', '', '| id | arm | task | green | calls | explore | preTrips | lateTrips | firstAuthor |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of runs) {
    const x = flat(r);
    L.push(`| ${r.id} | ${r.arm} | ${r.task} | ${r.green} | ${x.calls} | ${x.explore} | ${x.preTrips} | ${x.lateTrips} | ${r.firstAuthor ?? '-'} |`);
  }
  fs.writeFileSync(path.join(here, 'trips.md'), L.join('\n') + '\n');
  console.log(L.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
