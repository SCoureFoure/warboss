#!/usr/bin/env node
// warboss-horde hone review: read-only evidence from every project's ledger, an append-only decision
// log, and a comparison of two hone-batch results files. Never starts an agent, never calls a model.
//
// Usage:
//   node hone-review.mjs review --root <dir> [--since <ISO>] [--log <file>] [--json]
//   node hone-review.mjs decide '<json>' [--log <file>]
//   node hone-review.mjs compare --base <results.json> --new <results.json> [--json]
//
// See specs/hone-loop.spec.md.

import fs from 'node:fs';
import path from 'node:path';
import { discoverHordes } from './discover.mjs';
import { DEFAULT_PLUGIN_ROOT } from './run-stamp.mjs';

const DECISIONS = ['kept', 'rejected', 'deferred', 'nothing'];
const DECIDE_KEYS = ['reviewed', 'change', 'why', 'decision'];
const DEFAULT_LOG = path.join(DEFAULT_PLUGIN_ROOT, 'hone', 'decisions.jsonl');

function die(msg) {
  process.stderr.write(`hone-review: ${msg}\n`);
  process.exit(1);
}

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
// Object lines only; malformed lines are skipped.
function jsonLines(text) {
  const out = [];
  for (const ln of String(text).split(/\r?\n/)) {
    if (!ln.trim()) continue;
    try {
      const v = JSON.parse(ln);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
    } catch {
      // skip malformed line
    }
  }
  return out;
}
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
// Epoch ms of a row's string field, null when absent or unparsable.
const stamp = (row, key = 'ts') => {
  const t = typeof row[key] === 'string' ? Date.parse(row[key]) : NaN;
  return Number.isFinite(t) ? t : null;
};
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const median = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// `--flag value` for valued flags, bare `--flag` for boolean ones; anything else is a positional.
function parseArgs(argv, valued, bools) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positionals.push(a);
      continue;
    }
    const key = a.slice(2);
    if (bools.includes(key)) {
      flags[key] = true;
      continue;
    }
    if (!valued.includes(key)) die(`unknown flag ${a}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) die(`--${key} needs a value`);
    flags[key] = value;
    i++;
  }
  return { flags, positionals };
}

// ---------- review ----------

function review(argv) {
  const reviewed = new Date().toISOString();
  const { flags, positionals } = parseArgs(argv, ['root', 'since', 'log'], ['json']);
  if (positionals.length > 0) die(`unexpected argument ${positionals[0]}`);
  if (flags.root === undefined) die('review needs --root <dir>');
  const root = path.resolve(flags.root);
  if (!isDir(root)) die(`--root ${flags.root} is not an existing directory`);
  const decisions = jsonLines(readText(path.resolve(flags.log ?? DEFAULT_LOG)) ?? '');

  // Window start: --since, else the newest reviewed time in the log, else everything.
  let since = null;
  if (flags.since !== undefined) {
    const ms = Date.parse(flags.since);
    if (!Number.isFinite(ms)) die(`--since ${flags.since} is not a date`);
    since = new Date(ms).toISOString();
  } else {
    let newest = null;
    for (const d of decisions) {
      const t = stamp(d, 'reviewed');
      if (t !== null && (newest === null || t > newest)) newest = t;
    }
    if (newest !== null) since = new Date(newest).toISOString();
  }
  const sinceMs = since === null ? null : Date.parse(since);
  const inWindow = (t) => sinceMs === null || t > sinceMs;

  const winners = []; // { project, r }: the last verdict per agent, if it is in the window
  const defects = [];
  const names = new Set();
  let closed = 0;
  for (const h of discoverHordes(root)) {
    const project = h.project;
    const last = new Map();
    for (const r of jsonLines(readText(path.join(h.hordeDir, 'verdicts.jsonl')) ?? '')) {
      if (stamp(r) === null || r.agent_id === undefined) continue;
      last.set(r.agent_id, r);
    }
    for (const r of last.values()) {
      if (!inWindow(stamp(r))) continue;
      winners.push({ project, r });
      names.add(project);
    }

    const runs = jsonLines(readText(path.join(h.hordeDir, 'runs.jsonl')) ?? '').filter((r) => stamp(r) !== null);
    const taskOf = new Map();
    for (const r of runs) if (r.event === 'start') taskOf.set(r.run_id, typeof r.task === 'string' ? r.task : null);
    for (const r of runs) {
      if (!inWindow(stamp(r))) continue;
      if (r.event === 'end') {
        closed += 1;
        names.add(project);
      } else if (r.event === 'defect') {
        defects.push({ ts: r.ts, project, task: taskOf.get(r.run_id) ?? null, what: r.what ?? null });
        names.add(project);
      }
    }
  }

  const judged = winners.filter(({ r }) => r.round === 1 && (r.verdict === 'green' || r.verdict === 'red'));
  const greens = judged.filter(({ r }) => r.verdict === 'green').length;
  const reds = winners.filter(({ r }) => r.verdict === 'red');
  const byCause = {};
  for (const { r } of reds) {
    const c = r.cause ?? 'none';
    byCause[c] = (byCause[c] ?? 0) + 1;
  }
  // UNDECIDED: a red with no cause sorts first among the notes (its cause compares as the empty string)
  const notes = reds
    .filter(({ r }) => isText(r.note))
    .map(({ project, r }) => ({ ts: r.ts, project, slice: r.slice ?? null, cause: r.cause ?? null, note: r.note }))
    .sort((a, b) => cmpStr(a.cause ?? '', b.cause ?? '') || Date.parse(a.ts) - Date.parse(b.ts));
  defects.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));

  const result = {
    since,
    reviewed,
    projects: [...names].sort(),
    runs_closed: closed,
    first_try: { green: greens, judged: judged.length },
    reds: {
      total: reds.length,
      without_note: reds.length - notes.length,
      by_cause: byCause,
    },
    notes,
    defects,
    decisions,
  };
  if (flags.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(reviewText(result));
}

function reviewText(r) {
  const out = [];
  const p = (s) => out.push(s);
  p(`since ${r.since ?? 'the beginning'}, reviewed ${r.reviewed}`);
  p(`closed runs: ${r.runs_closed}`);
  const { green, judged } = r.first_try;
  const pct = judged ? `${Math.round((green / judged) * 100)}%` : 'n/a';
  p(`first tries: ${green}/${judged} (${pct})`);
  const causes = Object.entries(r.reds.by_cause)
    .sort(([a, x], [b, y]) => y - x || cmpStr(a, b))
    .map(([c, n]) => `${c} ${n}`)
    .join(', ');
  p(`failed tries by cause: ${causes || 'none'}`);
  p(`without a note: ${r.reds.without_note}`);
  if (r.notes.length) {
    p('');
    p('notes by cause:');
    let last;
    for (const n of r.notes) {
      const c = n.cause ?? '(no cause)';
      if (c !== last) {
        p(`  ${c}`);
        last = c;
      }
      p(`    ${n.ts} ${n.project} ${n.slice ?? '-'}: ${n.note}`);
    }
  }
  if (r.defects.length) {
    p('');
    p('defects:');
    for (const d of r.defects) p(`  ${d.ts} ${d.project} ${d.task ?? '-'}: ${d.what}`);
  }
  if (r.decisions.length) {
    p('');
    p('decisions:');
    for (const d of r.decisions) p(`  ${String(d.ts ?? '').slice(0, 10)} ${d.decision}: ${d.change} (${d.why})`);
  }
  return out.join('\n') + '\n';
}

// ---------- decide ----------

function decide(argv) {
  const { flags, positionals } = parseArgs(argv, ['log'], []);
  if (positionals.length !== 1) die('decide needs one JSON payload');
  let p;
  try {
    p = JSON.parse(positionals[0]);
  } catch {
    die('payload is not valid JSON');
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) die('payload must be a JSON object');
  for (const k of Object.keys(p)) if (!DECIDE_KEYS.includes(k)) die(`unknown payload key ${k}`);
  for (const k of DECIDE_KEYS) if (!(k in p)) die(`payload needs ${k}`);
  if (typeof p.reviewed !== 'string' || !Number.isFinite(Date.parse(p.reviewed))) die('reviewed must be a date');
  for (const k of ['change', 'why']) if (!isText(p[k])) die(`${k} must be a non-blank string`);
  if (!DECISIONS.includes(p.decision)) die(`decision must be one of ${DECISIONS.join(', ')}`);

  const logFile = path.resolve(flags.log ?? DEFAULT_LOG);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const row = { ts: new Date().toISOString(), reviewed: p.reviewed, change: p.change, decision: p.decision, why: p.why };
  fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
  process.stdout.write(`decision logged: ${p.decision} - ${p.change}\n`);
}

// ---------- compare ----------

// Rows of a hone-batch results file, keyed by task later; a file with no rows array is refused.
function loadRows(file) {
  const text = readText(path.resolve(file));
  if (text === null) die(`cannot read ${file}`);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    die(`${file} is not valid JSON`);
  }
  if (!data || !Array.isArray(data.rows)) die(`${file} has no rows array`);
  // UNDECIDED: a row with no string task is ignored, not refused
  return data.rows.filter((r) => r && typeof r === 'object' && typeof r.task === 'string');
}

function groupByTask(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.task)) m.set(r.task, []);
    m.get(r.task).push(r);
  }
  return m;
}

function sideSummary(rows) {
  const ft = rows.filter((r) => r.first_try && isNum(r.first_try.green) && isNum(r.first_try.judged));
  const judged = ft.reduce((a, r) => a + r.first_try.judged, 0);
  const green = ft.reduce((a, r) => a + r.first_try.green, 0);
  return {
    runs: rows.length,
    passed: rows.filter((r) => r.hidden && r.hidden.ok === true).length,
    false_greens: rows.filter((r) => r.false_green === true).length,
    first_try_rate: judged ? green / judged : null,
    escalations_per_run: mean(rows.map((r) => r.escalations).filter(isNum)),
    median_minutes: median(rows.map((r) => r.minutes).filter(isNum)),
    usd_per_run: mean(rows.map((r) => r.usd?.total).filter(isNum)),
  };
}

function quality(b, n) {
  const pb = b.passed / b.runs;
  const pn = n.passed / n.runs;
  const fb = b.false_greens / b.runs;
  const fn = n.false_greens / n.runs;
  if (pn < pb || fn > fb) return 'worse';
  if (pn > pb || fn < fb) return 'better';
  return 'same';
}

// Each measure alone: unknown when any value on either side is missing, else by the ranges.
function measure(baseVals, newVals) {
  if (![...baseVals, ...newVals].every(isNum)) return 'unknown';
  if (Math.max(...newVals) < Math.min(...baseVals)) return 'better';
  if (Math.min(...newVals) > Math.max(...baseVals)) return 'worse';
  return 'unclear';
}

function suggest(jobs) {
  const has = (k, w) => jobs.some((j) => j[k] === w);
  const list = (pred) => jobs.filter(pred).map((j) => j.task).join(', ');
  const names = (k, w) => list((j) => j[k] === w);
  if (has('quality', 'worse')) return ['reject', `quality got worse on ${names('quality', 'worse')}.`];
  if (has('time', 'worse')) {
    return has('quality', 'better')
      ? ['owner', `time got worse on ${names('time', 'worse')} while quality got better.`]
      : ['reject', `time got worse on ${names('time', 'worse')} with no quality gain.`];
  }
  if (jobs.some((j) => j.time === 'unknown' || j.cost === 'unknown')) {
    return ['owner', `time or cost is unknown on ${list((j) => j.time === 'unknown' || j.cost === 'unknown')}.`];
  }
  if (has('quality', 'better')) {
    return ['owner', `quality got better on ${names('quality', 'better')}, but a few runs cannot prove a quality gain.`];
  }
  if (has('cost', 'worse')) {
    return has('time', 'better')
      ? ['owner', `cost got worse on ${names('cost', 'worse')} while time got better.`]
      : ['reject', `cost got worse on ${names('cost', 'worse')} with no time gain.`];
  }
  if (has('time', 'better') || has('cost', 'better')) {
    return ['keep', `time or cost got better on ${list((j) => j.time === 'better' || j.cost === 'better')} with no quality loss.`];
  }
  return ['reject', 'no job got clearly better on quality, time or cost.'];
}

function compare(argv) {
  const { flags, positionals } = parseArgs(argv, ['base', 'new'], ['json']);
  if (positionals.length > 0) die(`unexpected argument ${positionals[0]}`);
  if (flags.base === undefined || flags.new === undefined) die('compare needs --base <results.json> and --new <results.json>');
  const baseTasks = groupByTask(loadRows(flags.base));
  const newTasks = groupByTask(loadRows(flags.new));
  const shared = [...baseTasks.keys()].filter((k) => newTasks.has(k)).sort();
  if (shared.length === 0) die('no task is in both results files');
  const skipped = [...new Set([...baseTasks.keys(), ...newTasks.keys()])].filter((k) => !shared.includes(k)).sort();

  const tasks = shared.map((task) => {
    const bRows = baseTasks.get(task);
    const nRows = newTasks.get(task);
    const base = sideSummary(bRows);
    const next = sideSummary(nRows);
    return {
      task,
      base,
      new: next,
      quality: quality(base, next),
      time: measure(bRows.map((r) => r.minutes), nRows.map((r) => r.minutes)),
      cost: measure(bRows.map((r) => r.usd?.total), nRows.map((r) => r.usd?.total)),
    };
  });
  const [suggestion, reason] = suggest(tasks);
  const result = { tasks, skipped, suggestion, reason };
  if (flags.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(compareText(result));
}

function compareText(r) {
  const out = [];
  const pass = (s) => (s.runs ? `${Math.round((s.passed / s.runs) * 100)}% pass, ${s.false_greens} false greens` : 'n/a');
  const min = (v) => (v === null ? 'n/a' : `${v.toFixed(1)}min`);
  const num = (v) => (v === null ? 'n/a' : v.toFixed(2));
  const pct = (v) => (v === null ? 'n/a' : `${Math.round(v * 100)}%`);
  const usd = (v) => (v === null ? 'n/a' : `$${v.toFixed(4)}`);
  for (const j of r.tasks) {
    out.push(`${j.task} quality ${j.quality}: base ${pass(j.base)} | new ${pass(j.new)}`);
    // UNDECIDED: "flagged choices per run" on the time line is read as questions per run (escalations)
    out.push(`${j.task} time ${j.time}: base median ${min(j.base.median_minutes)}, ${num(j.base.escalations_per_run)} questions/run, first try ${pct(j.base.first_try_rate)} | new median ${min(j.new.median_minutes)}, ${num(j.new.escalations_per_run)} questions/run, first try ${pct(j.new.first_try_rate)}`);
    out.push(`${j.task} cost ${j.cost}: base ${usd(j.base.usd_per_run)} per run | new ${usd(j.new.usd_per_run)} per run`);
  }
  if (r.skipped.length) out.push(`skipped: ${r.skipped.join(', ')}`);
  out.push(`suggestion: ${r.suggestion} - ${r.reason}`);
  return out.join('\n') + '\n';
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'review') review(rest);
else if (cmd === 'decide') decide(rest);
else if (cmd === 'compare') compare(rest);
else die(cmd ? `unknown subcommand ${cmd}` : 'usage: review | decide | compare');
