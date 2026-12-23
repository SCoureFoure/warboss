#!/usr/bin/env node
// warboss-horde hone batch: prepares throwaway copies of the fixed hone tasks for a
// batch of test runs, then scores the finished runs. Never starts an agent, never calls a model.
//
// Usage:
//   node hone-batch.mjs prepare --out <dir> [--runs <n>] [--plugin <dir>] [--tasks <dir>]... [--only <name>[,<name>...]]
//   node hone-batch.mjs score --out <dir> --transcripts <dir> --ledger <file> [--tasks <dir>]... [--tiers <file>]
//
// --tasks may be repeated: the tasks of all folders are merged, and one name in two folders is refused.
// A task folder holds repo/ and hidden.test.mjs or hidden/. Optional task.json:
//   { "setup": "<command>", "own_tests": "<command>", "hidden_tests": "<command>" }
// setup runs in each run folder after the copy. own_tests and hidden_tests run through the shell
// in the run folder; hidden/ is copied into the run only while hidden_tests runs, then deleted.
//
// Hidden tests (<tasks>/<task>/hidden.test.mjs and <tasks>/<task>/hidden/) are never copied into
// a run or into the plugin snapshot, except hidden/ for the duration of a score. A run cannot read
// them while it runs. See specs/hone-loop.spec.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { versionStamp, DEFAULT_PLUGIN_ROOT } from './run-stamp.mjs';
import { rowUsd, roleOf, parseLedgerText } from './cost-core.mjs';

// Only these parts of the plugin are snapshot, so hone/ and test/ stay out of reach.
const SNAPSHOT = ['.claude-plugin', 'agents', 'scripts', 'skills', 'tiers.json'];
const TIMEOUT_MS = 120000;
const SHELL_TIMEOUT_MS = 300000;
const TASK_KEYS = ['setup', 'own_tests', 'hidden_tests'];
const CLAIMS = ['green', 'red', 'abandoned'];

const PROMPT = [
  'HONE-RUN:{ID}',
  'You are running one complete task as the WARBOSS, following a skill file exactly as if it had been loaded into your session.',
  '',
  '- Skill to follow: {PLUGIN}/skills/delegate/SKILL.md . Read it first. Wherever it says ${CLAUDE_PLUGIN_ROOT}, use {PLUGIN} .',
  '- Project directory: {DIR} . The request is in TASK.md there. Treat this directory as the whole repo: everything you or your subagents read or write goes under it, apart from the skill folder above. Do not look at anything else on this machine, and do not use the web.',
  '- Run every ledger.mjs command with {DIR} as the working directory. Cost rows are written elsewhere, so record verdicts with the subagent\'s id, `annotate agent-<id> \'<json>\'`, never with `latest`.',
  '- Your subagents are warboss-horde:doer and warboss-horde:runner, dispatched with the Agent tool and the per-call model the skill tells you to use. Give them absolute paths. Wait for each one to finish before you judge it.',
  '- If a nested dispatch is refused, do not build the task yourself: stop and report the error.',
  '- No one can answer questions. Where the skill says to escalate, make the choice and count it in `escalations`.',
  '- Do not commit or push.',
  '',
  'When the run is closed, reply with one line: the outcome you recorded and the number of escalations.',
].join('\n');

function die(msg) {
  process.stderr.write(`hone-batch: ${msg}\n`);
  process.exit(1);
}

const toSlash = (p) => p.split(path.sep).join('/');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const readJson = (file) => {
  const text = readText(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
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

// Every `--flag value` pair; anything else is refused. --tasks may repeat and collects into an array.
function parseFlags(argv, allowed) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) die(`unexpected argument ${a}`);
    const key = a.slice(2);
    if (!allowed.includes(key)) die(`unknown flag --${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) die(`--${key} needs a value`);
    if (key === 'tasks') flags.tasks = [...(flags.tasks ?? []), value];
    else flags[key] = value;
    i++;
  }
  return flags;
}

// The --tasks folders, resolved; null when the flag is absent.
const tasksFolders = (f) => (f.tasks ? [...new Set(f.tasks.map((d) => path.resolve(d)))] : null);

// A task folder: repo/ plus hidden.test.mjs or hidden/. Returns the parsed task.json keys, {} when absent.
// Anything malformed is refused, never guessed at.
function taskSpec(taskDir) {
  const file = path.join(taskDir, 'task.json');
  const spec = {};
  if (fs.existsSync(file)) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      die(`${file} is not valid JSON`);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) die(`${file} must be a JSON object`);
    for (const k of TASK_KEYS) {
      if (!(k in raw)) continue;
      if (typeof raw[k] !== 'string' || raw[k].length === 0) die(`${file}: ${k} must be a non-empty string`);
      spec[k] = raw[k];
    }
  }
  const hiddenDir = path.join(taskDir, 'hidden');
  const hasHiddenDir = fs.existsSync(hiddenDir) && fs.statSync(hiddenDir).isDirectory();
  if (hasHiddenDir && spec.hidden_tests === undefined) die(`${taskDir} has hidden/ but no hidden_tests in task.json`);
  if (spec.hidden_tests !== undefined && !hasHiddenDir) die(`${taskDir} has hidden_tests but no hidden/ folder`);
  return spec;
}

// Runs a task command through the shell in dir; NODE_TEST_CONTEXT is removed as for node tests.
function runShell(cmd, dir) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(cmd, { shell: true, cwd: dir, env, encoding: 'utf8', timeout: SHELL_TIMEOUT_MS });
}

// Every file under dir as a path relative to dir, recursive.
function listFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// Task folders are the ones holding a repo/; names sorted by plain string compare.
function listTasks(tasksDir) {
  let entries;
  try {
    entries = fs.readdirSync(tasksDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(tasksDir, e.name, 'repo')))
    .map((e) => e.name)
    .sort();
}

function buildPrompt(id, pluginDir, dir) {
  const filled = { ID: id, PLUGIN: pluginDir, DIR: dir };
  return PROMPT.replace(/\{(ID|PLUGIN|DIR)\}/g, (_, k) => filled[k]);
}

// Merges the task folders, sorted by name. A name in two folders is refused.
function collectTasks(folders) {
  const found = new Map();
  for (const dir of folders) {
    for (const name of listTasks(dir)) {
      if (found.has(name)) die(`task ${name} is in two folders: ${found.get(name)} and ${path.join(dir, name)}`);
      found.set(name, path.join(dir, name));
    }
  }
  return [...found.keys()].sort().map((name) => ({ name, dir: found.get(name) }));
}

function prepare(argv) {
  const f = parseFlags(argv, ['out', 'runs', 'plugin', 'tasks', 'only']);
  if (!f.out) die('prepare needs --out <dir>');
  const runsArg = f.runs ?? '3';
  if (!/^\d+$/.test(runsArg) || Number(runsArg) < 1) die('--runs must be a whole number of 1 or more');
  const n = Number(runsArg);

  const out = path.resolve(f.out);
  if (fs.existsSync(out)) die(`${out} already exists`);
  const pluginRoot = path.resolve(f.plugin ?? DEFAULT_PLUGIN_ROOT);
  const folders = tasksFolders(f) ?? [path.resolve(path.join(DEFAULT_PLUGIN_ROOT, 'hone', 'tasks'))];
  const all = collectTasks(folders);
  if (all.length === 0) die(`no tasks found in ${folders.join(', ')}`);
  let tasks = all;
  if (f.only !== undefined) {
    const want = f.only.split(',');
    for (const w of want) if (!all.some((t) => t.name === w)) die(`--only: no task named ${w}`);
    tasks = all.filter((t) => want.includes(t.name));
  }
  // Every task.json is checked before anything is written, so a refused prepare leaves nothing behind.
  // UNDECIDED: a task folder with repo/ but neither hidden.test.mjs nor hidden/ is refused here; before this change prepare accepted it and only score refused it
  for (const t of tasks) {
    if (!fs.existsSync(path.join(t.dir, 'hidden.test.mjs')) && !fs.existsSync(path.join(t.dir, 'hidden'))) {
      die(`task ${t.name} has neither hidden.test.mjs nor hidden/`);
    }
  }
  const specs = new Map(tasks.map((t) => [t.name, taskSpec(t.dir)]));
  // Checked before anything is written, so a refused prepare leaves nothing behind.
  const stamp = versionStamp(pluginRoot);
  if (stamp.plugin_version === null || stamp.skill_hash === null) {
    die(`plugin at ${pluginRoot} has no readable version or delegate skill`);
  }

  fs.mkdirSync(out, { recursive: true });
  const snap = path.join(out, 'plugin');
  fs.mkdirSync(snap);
  for (const name of SNAPSHOT) {
    const src = path.join(pluginRoot, name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(snap, name), { recursive: true });
  }
  // This script describes the hidden tests, so it stays out of the snapshot too.
  fs.rmSync(path.join(snap, 'scripts', 'hone-batch.mjs'), { force: true });
  // The hone skill and the review script describe the test itself, so a run must not learn that it is a test.
  fs.rmSync(path.join(snap, 'scripts', 'hone-review.mjs'), { force: true });
  fs.rmSync(path.join(snap, 'skills', 'hone'), { recursive: true, force: true });

  fs.mkdirSync(path.join(out, 'runs'));
  const runs = [];
  for (const t of tasks) {
    const { setup } = specs.get(t.name);
    for (let i = 1; i <= n; i++) {
      const id = `${t.name}-${i}`;
      const dir = path.join(out, 'runs', id);
      // Only repo/ is copied; hidden.test.mjs and hidden/ sit beside it and never enter a run.
      // node_modules is skipped at any depth: its workspace links point back at the original.
      fs.cpSync(path.join(t.dir, 'repo'), dir, {
        recursive: true,
        filter: (src) => !(path.basename(src) === 'node_modules' && fs.statSync(src).isDirectory()),
      });
      if (setup !== undefined) {
        const res = runShell(setup, dir);
        if (res.status !== 0) {
          const tail = `${res.stdout ?? ''}${res.stderr ?? ''}`.replace(/\s+$/, '').split(/\r?\n/).slice(-5).join('\n');
          const why = isTimeout(res) ? 'timed out' : `exit ${res.status}`;
          die(`setup failed in run ${id} (${why}):\n${tail}`);
        }
      }
      runs.push({ id, task: t.name, task_dir: t.dir, dir, prompt: buildPrompt(id, toSlash(snap), toSlash(dir)) });
    }
  }

  const plan = { plugin_version: stamp.plugin_version, skill_hash: stamp.skill_hash, created: new Date().toISOString(), runs };
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  // One file per prompt, so the session can dispatch by path instead of repeating the text.
  fs.mkdirSync(path.join(out, 'prompts'));
  for (const r of runs) fs.writeFileSync(path.join(out, 'prompts', `${r.id}.md`), r.prompt + '\n');
  for (const r of runs) process.stdout.write(`${r.id}  ${r.dir}\n`);
}

// Runs node --test-style children; NODE_TEST_CONTEXT is removed or they report nothing.
function nodeTest(args, cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: TIMEOUT_MS });
}
const isTimeout = (res) => !!res.error && res.error.code === 'ETIMEDOUT';

function hiddenResult(src, runDir) {
  if (!fs.existsSync(src)) die(`no hidden test at ${src}`); // UNDECIDED: a task with no hidden.test.mjs is refused, not scored as failing
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hone-hidden-'));
  let res;
  try {
    const copy = path.join(tmp, 'hidden.test.mjs');
    fs.copyFileSync(src, copy);
    res = nodeTest(['--test', '--test-reporter=tap', copy], tmp, { TASK_DIR: runDir });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const out = res.stdout ?? '';
  const timedOut = isTimeout(res);
  const count = (label) => {
    const m = out.match(new RegExp(`^# ${label} (\\d+)\\s*$`, 'm'));
    return m ? Number(m[1]) : 0;
  };
  // Top-level TAP lines only: subtests are indented.
  const failing = timedOut ? ['(timed out)'] : [...out.matchAll(/^not ok \d+ - (.*?)\s*$/gm)].map((m) => m[1]);
  return { ok: !timedOut && res.status === 0, pass: count('pass'), fail: count('fail'), failing };
}

// hidden/ files are copied into the run for the length of hidden_tests, then deleted.
function hiddenCommandResult(hiddenDir, cmd, runDir) {
  const rels = listFiles(hiddenDir);
  // A clash is refused before anything is copied, so the run's own files are never replaced.
  for (const rel of rels) {
    const target = path.join(runDir, rel);
    if (!fs.existsSync(target)) continue;
    const same =
      fs.statSync(target).isFile() &&
      Buffer.compare(fs.readFileSync(target), fs.readFileSync(path.join(hiddenDir, rel))) === 0;
    if (!same) die(`hidden file ${rel} clashes with a different file in the run`);
  }
  const placed = [];
  let res;
  try {
    for (const rel of rels) {
      const target = path.join(runDir, rel);
      placed.push(target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(hiddenDir, rel), target);
    }
    res = runShell(cmd, runDir);
  } finally {
    for (const target of placed) fs.rmSync(target, { force: true });
  }
  const timedOut = isTimeout(res);
  const out = (res.stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  const pass = [...out.matchAll(/^ok \d+/gm)].length;
  const fail = [...out.matchAll(/^not ok \d+/gm)].length;
  // UNDECIDED: a `not ok N` line with no ` - name` is listed with an empty name
  const names = [...out.matchAll(/^not ok \d+(?: - (.*?))?\s*$/gm)].map((m) => (m[1] ?? '').replace(/ # time=.*$/, ''));
  let failing = timedOut ? ['(timed out)'] : names;
  // UNDECIDED: exit 0 with no ok and no not-ok lines leaves failing empty (ok is false, but no name is listed)
  if (!timedOut && res.status !== 0 && failing.length === 0) failing = ['(command failed)'];
  return { ok: !timedOut && res.status === 0 && pass >= 1 && fail === 0, pass, fail, failing };
}

// Last `end` event in the run's own ledger; null when the run never closed.
function lastEnd(runDir) {
  const text = readText(path.join(runDir, '.warboss-horde', 'runs.jsonl'));
  if (text === null) return null;
  let end = null;
  for (const r of jsonLines(text)) if (r.event === 'end') end = r;
  return end;
}

// Last verdict per agent wins; only round-1 verdicts count toward first-try.
function firstTry(runDir) {
  const last = new Map();
  const text = readText(path.join(runDir, '.warboss-horde', 'verdicts.jsonl')) ?? '';
  for (const r of jsonLines(text)) {
    if (r.agent_id !== undefined) last.set(r.agent_id, r); // UNDECIDED: verdict lines with no agent_id are ignored
  }
  const ft = { green: 0, judged: 0 };
  for (const r of last.values()) {
    if (r.round !== 1) continue;
    if (r.verdict === 'green') {
      ft.judged += 1;
      ft.green += 1;
    } else if (r.verdict === 'red') {
      ft.judged += 1;
    }
  }
  return ft;
}

// Every agent-<hex>.jsonl in the transcripts folder, keyed by hex, in sorted name order.
function loadTranscripts(dir) {
  const texts = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^agent-.+\.jsonl$/.test(n)).sort();
  } catch {
    return texts;
  }
  for (const n of names) {
    const text = readText(path.join(dir, n));
    if (text !== null) texts.set(n.slice('agent-'.length, -'.jsonl'.length), text);
  }
  return texts;
}

// Root: the one transcript whose FIRST line names this run as HONE-RUN:<id>, and that belongs to this batch.
// The first line is normalized (runs of 2+ backslashes become "/") for comparison; a candidate is dropped when
// it names /prompts/<id>.md under another folder than out, and one that names our own prompt file wins. Exactly one left is the root; none or several is null.
function findRoot(transcripts, id, out) {
  // UNDECIDED: the marker followed by end-of-line counts as a boundary (the lookahead matches at end of string)
  const re = new RegExp(`HONE-RUN:${escapeRe(id)}(?!\\w)`);
  const promptNeedle = `/prompts/${id}.md`.toLowerCase();
  const ownPrompt = `${toSlash(out)}/prompts/${id}.md`.toLowerCase();
  const named = []; // names this batch's prompt file: only the test agent does, a worker may carry a copied marker
  const candidates = [];
  for (const [hex, text] of transcripts) {
    const first = text.split(/\r?\n/, 1)[0];
    if (!re.test(first)) continue;
    // UNDECIDED: "a run of backslashes that stands before a path character" names no path-character set; the regex /\\\\+/g is applied to every run of 2+ backslashes
    const norm = first.replace(/\\\\+/g, '/').toLowerCase();
    if (norm.includes(promptNeedle) && !norm.includes(ownPrompt)) continue;
    (norm.includes(ownPrompt) ? named : candidates).push(hex);
  }
  const pool = named.length ? named : candidates;
  return pool.length === 1 ? pool[0] : null;
}

// Every agent id reached from the root (root excluded). Each id is followed only when it has a transcript.
function reachedFrom(root, transcripts) {
  const seen = new Set([root]);
  const queue = [root];
  while (queue.length) {
    const cur = queue.shift();
    for (const m of transcripts.get(cur).matchAll(/"agentId":"([0-9a-f]+)"/g)) {
      const hex = m[1];
      if (seen.has(hex)) continue;
      // UNDECIDED: an id reached with no transcript file of its own still counts toward agents
      seen.add(hex);
      if (transcripts.has(hex)) queue.push(hex);
    }
  }
  seen.delete(root);
  return seen;
}

function minutesOf(text) {
  const stamps = jsonLines(text)
    .map((r) => (typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN))
    .filter(Number.isFinite);
  // UNDECIDED: a root transcript with no timestamps gives minutes null
  if (stamps.length === 0) return null;
  return (stamps[stamps.length - 1] - stamps[0]) / 60000;
}

// Root rows go to orchestrator; reached rows to doer or ops. Null when no root row, or any row is unpriced.
function usdOf(root, reached, rows, tiers) {
  const rootKey = `agent-${root}`;
  const keys = new Set([...reached].map((h) => `agent-${h}`));
  const usd = { orchestrator: 0, doer: 0, ops: 0 };
  let hasRoot = false;
  for (const row of rows) {
    let slot;
    if (row.agent_id === rootKey) {
      hasRoot = true;
      slot = 'orchestrator';
    } else if (keys.has(row.agent_id)) {
      slot = roleOf(row) === 'doer' ? 'doer' : 'ops';
    } else {
      continue;
    }
    const { low } = rowUsd(row, tiers);
    // UNDECIDED: one unpriced row makes the whole usd null rather than a partial sum
    if (typeof low !== 'number') return null;
    usd[slot] += low;
  }
  if (!hasRoot) return null;
  return { orchestrator: usd.orchestrator, doer: usd.doer, ops: usd.ops, total: usd.orchestrator + usd.doer + usd.ops };
}

// --tasks folders first (first one holding the task wins), else the run's task_dir from the plan, else the default folder.
function runTaskDir(run, folders) {
  if (folders) {
    for (const d of folders) {
      const cand = path.join(d, run.task);
      if (fs.existsSync(path.join(cand, 'repo'))) return cand;
    }
    // UNDECIDED: a run whose task is in none of the --tasks folders is refused, not scored from the plan's task_dir
    die(`task ${run.task} is in none of the --tasks folders`);
  }
  if (typeof run.task_dir === 'string') return run.task_dir;
  return path.join(path.resolve(path.join(DEFAULT_PLUGIN_ROOT, 'hone', 'tasks')), run.task);
}

function buildRow(run, ctx) {
  const taskDir = runTaskDir(run, ctx.tasksFolders);
  const spec = taskSpec(taskDir);
  // Own tests run before the hidden files are put in place.
  const own = spec.own_tests !== undefined ? runShell(spec.own_tests, run.dir) : nodeTest(['--test'], run.dir);
  const hidden =
    spec.hidden_tests !== undefined
      ? hiddenCommandResult(path.join(taskDir, 'hidden'), spec.hidden_tests, run.dir)
      : hiddenResult(path.join(taskDir, 'hidden.test.mjs'), run.dir);
  const end = lastEnd(run.dir);
  const claimed = end && CLAIMS.includes(end.outcome) ? end.outcome : null;
  const escalations = end && typeof end.escalations === 'number' ? end.escalations : null;

  const root = findRoot(ctx.transcripts, run.id, ctx.out);
  let agents = 0;
  let minutes = null;
  let usd = null;
  if (root !== null) {
    const reached = reachedFrom(root, ctx.transcripts);
    agents = reached.size;
    minutes = minutesOf(ctx.transcripts.get(root));
    usd = usdOf(root, reached, ctx.ledgerRows, ctx.tiers);
  }

  return {
    id: run.id,
    task: run.task,
    hidden,
    own_tests_ok: !isTimeout(own) && own.status === 0,
    claimed,
    false_green: claimed === 'green' && !hidden.ok,
    escalations,
    first_try: firstTry(run.dir),
    agents,
    minutes,
    usd,
  };
}

const median = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const nums = (xs) => xs.filter((x) => typeof x === 'number');

function summarize(task, rows) {
  const green = rows.reduce((a, r) => a + r.first_try.green, 0);
  const judged = rows.reduce((a, r) => a + r.first_try.judged, 0);
  return {
    task,
    runs: rows.length,
    passed: rows.filter((r) => r.hidden.ok).length,
    false_greens: rows.filter((r) => r.false_green).length,
    own_tests_ok: rows.filter((r) => r.own_tests_ok).length,
    first_try_rate: judged ? green / judged : null,
    escalations_per_run: mean(nums(rows.map((r) => r.escalations))),
    median_minutes: median(nums(rows.map((r) => r.minutes))),
    usd_per_run: mean(nums(rows.map((r) => (r.usd ? r.usd.total : null)))),
  };
}

function rowLine(r) {
  const total = r.usd ? `$${r.usd.total.toFixed(4)}` : 'n/a';
  const minutes = r.minutes === null ? 'n/a' : `${r.minutes.toFixed(1)}min`;
  const claimed = r.claimed ?? 'none';
  const fg = r.false_green ? '  FALSE GREEN' : '';
  return `${r.id}  ${r.hidden.ok ? 'PASS' : 'FAIL'}  hidden ${r.hidden.pass}/${r.hidden.pass + r.hidden.fail}  claimed ${claimed}${fg}  ${minutes}  ${total}`;
}

function summaryLine(s) {
  const pct = s.first_try_rate === null ? 'n/a' : `${Math.round(s.first_try_rate * 100)}%`;
  const q = s.escalations_per_run === null ? 'n/a' : s.escalations_per_run.toFixed(2);
  const med = s.median_minutes === null ? 'n/a' : `${s.median_minutes.toFixed(1)}min`;
  const usd = s.usd_per_run === null ? 'n/a' : `$${s.usd_per_run.toFixed(4)}`;
  return `${s.task}  passed ${s.passed}/${s.runs}  false greens ${s.false_greens}  first-try ${pct}  questions/run ${q}  median ${med}  $/run ${usd}`;
}

function score(argv) {
  const f = parseFlags(argv, ['out', 'transcripts', 'ledger', 'tasks', 'tiers']);
  if (!f.out || !f.transcripts || !f.ledger) die('score needs --out, --transcripts and --ledger');
  const out = path.resolve(f.out);
  const planFile = path.join(out, 'plan.json');
  const plan = readJson(planFile);
  if (plan === null || !Array.isArray(plan.runs)) die(`no readable plan at ${planFile}`);
  const tiers = readJson(path.resolve(f.tiers ?? path.join(DEFAULT_PLUGIN_ROOT, 'tiers.json')));
  if (tiers === null) die('cannot read tiers.json');
  const ledgerText = readText(path.resolve(f.ledger));
  if (ledgerText === null) die(`cannot read ledger ${f.ledger}`); // UNDECIDED: a missing ledger file is refused, not treated as empty

  const ctx = {
    tasksFolders: tasksFolders(f),
    tiers,
    ledgerRows: parseLedgerText(ledgerText).rows,
    transcripts: loadTranscripts(path.resolve(f.transcripts)),
    out,
  };
  const rows = plan.runs.map((run) => buildRow(run, ctx));
  const tasks = [...new Set(rows.map((r) => r.task))].sort();
  const summary = [...tasks.map((t) => summarize(t, rows.filter((r) => r.task === t))), summarize('all', rows)];

  const results = {
    plugin_version: plan.plugin_version,
    skill_hash: plan.skill_hash,
    scored: new Date().toISOString(),
    rows,
    summary,
  };
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');

  for (const r of rows) {
    process.stdout.write(rowLine(r) + '\n');
    if (!r.hidden.ok) for (const name of r.hidden.failing) process.stdout.write(`    ${name}\n`);
  }
  for (const s of summary) process.stdout.write(summaryLine(s) + '\n');
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'prepare') prepare(rest);
else if (cmd === 'score') score(rest);
else die(cmd ? `unknown command ${cmd}` : 'usage: prepare | score');
