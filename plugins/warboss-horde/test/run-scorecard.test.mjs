// Regression guard for the hone-loop scorecard (specs/hone-loop.spec.md, AC30–AC35):
// `ledger.mjs run defect`, the quality / owner time / efficiency aggregates per skill
// version, and the cutoff that keeps pre-tracking rows out of `unattributed_rows`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rowUsd } from '../scripts/cost-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const ledgerScript = path.resolve(pluginRoot, 'scripts', 'ledger.mjs');
const tiers = JSON.parse(fs.readFileSync(path.resolve(pluginRoot, 'tiers.json'), 'utf8'));

const T = (hh, mm = 0) => `2026-12-16T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;
const row = (agent_type, agent_id, ts, input, output) => ({
  ts, source: 'hook', session_id: 's1', agent_type, agent_id, model: 'claude-haiku-4-5',
  tokens: input + output, input, output, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
});
const doer = (id, ts, input = 1000, output = 100) => row('warboss-horde:doer', id, ts, input, output);
const runner = (id, ts) => row('warboss-horde:runner', id, ts, 500, 50);
const orch = (ts, input) => row('warboss-orchestrator', 'orchestrator-s1', ts, input, 0);
const verdict = (agent_id, v, round) => ({ ts: T(0), agent_id, verdict: v, ...(round ? { round } : {}) });
const startEv = (run_id, ts, skill_hash = 'hhhhhhhhhhhh') =>
  ({ event: 'start', run_id, ts, task: 't', plugin_version: '0.0.0', skill_hash });
const endEv = (run_id, ts, outcome = 'green', extra = {}) => ({ event: 'end', run_id, ts, outcome, ...extra });
const defectEv = (run_id, ts, what) => ({ event: 'defect', run_id, ts, what });

const usd = (r) => rowUsd(r, tiers).low;
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

// A repo directory with its `.warboss-horde/` files; returns the repo path.
function repo({ runs, ledger, verdicts }, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-score-'))) {
  const horde = path.join(dir, '.warboss-horde');
  fs.mkdirSync(horde, { recursive: true });
  for (const [file, objs] of [['runs.jsonl', runs], ['ledger.jsonl', ledger], ['verdicts.jsonl', verdicts]]) {
    if (objs) fs.writeFileSync(path.join(horde, file), objs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  }
  return dir;
}

const runsText = (dir) => fs.readFileSync(path.join(dir, '.warboss-horde', 'runs.jsonl'), 'utf8');
const events = (dir) => runsText(dir).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

function cli(dir, args) {
  return spawnSync(process.execPath, [ledgerScript, ...args], {
    encoding: 'utf8',
    cwd: dir,
    env: { ...process.env, WARBOSS_LEDGER: '', WARBOSS_VERDICTS: '', WARBOSS_RUNS: '' },
  });
}

function board(dir, extra = []) {
  const res = cli(dir, ['runs', '--json', ...extra]);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

// --- run defect --------------------------------------------------------------

test('AC30: run defect appends one event to the named green run', () => {
  const dir = repo({ runs: [startEv('run-a', T(1)), endEv('run-a', T(2)), startEv('run-b', T(3)), endEv('run-b', T(4))] });
  const res = cli(dir, ['run', 'defect', '{"run_id":"run-a","what":"button does nothing"}']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes('run-a'));
  const ev = events(dir);
  assert.equal(ev.length, 5);
  assert.equal(ev[4].event, 'defect');
  assert.equal(ev[4].run_id, 'run-a');
  assert.equal(ev[4].what, 'button does nothing');
  assert.ok(!Number.isNaN(Date.parse(ev[4].ts)));
});

test('AC30: latest is the green run that ended last, and an open run stays open', () => {
  const dir = repo({
    runs: [
      startEv('run-old', T(1)), endEv('run-old', T(2)),
      startEv('run-good', T(3)), endEv('run-good', T(4)),
      startEv('run-red', T(5)), endEv('run-red', T(6), 'red'),
      startEv('run-gone', T(7)), endEv('run-gone', T(8), 'abandoned'),
      startEv('run-open', T(9)),
    ],
  });
  const res = cli(dir, ['run', 'defect', '{"run_id":"latest","what":"w"}']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(events(dir).at(-1).run_id, 'run-good');
  assert.ok(cli(dir, ['run', 'status']).stdout.includes('run-open'));
});

const MIXED = [
  startEv('run-green', T(1)), endEv('run-green', T(2)),
  startEv('run-red', T(3)), endEv('run-red', T(4), 'red'),
  startEv('run-gone', T(5)), endEv('run-gone', T(6), 'abandoned'),
  startEv('run-open', T(7)),
];
for (const [label, payload, runs] of [
  ['missing what', '{"run_id":"run-green"}', MIXED],
  ['empty what', '{"run_id":"run-green","what":""}', MIXED],
  ['non-string what', '{"run_id":"run-green","what":3}', MIXED],
  ['missing run_id', '{"what":"w"}', MIXED],
  ['an unknown run', '{"run_id":"run-nope","what":"w"}', MIXED],
  ['an open run', '{"run_id":"run-open","what":"w"}', MIXED],
  ['a red run', '{"run_id":"run-red","what":"w"}', MIXED],
  ['an abandoned run', '{"run_id":"run-gone","what":"w"}', MIXED],
  ['latest with no green run', '{"run_id":"latest","what":"w"}', MIXED.slice(2)],
  ['invalid JSON', '{what', MIXED],
]) {
  test(`AC31: run defect refuses ${label}`, () => {
    const dir = repo({ runs });
    const before = runsText(dir);
    const res = cli(dir, ['run', 'defect', payload]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^ledger: /);
    assert.equal(runsText(dir), before);
  });
}

// --- board -------------------------------------------------------------------

test('AC32: a run lists its defects in order and counts first tries from round 1 only', () => {
  const dir = repo({
    runs: [
      startEv('run-a', T(1)), endEv('run-a', T(3)),
      startEv('run-b', T(4)), endEv('run-b', T(5)),
      defectEv('run-a', T(6), 'first'), defectEv('run-a', T(7), 'second'), defectEv('run-ghost', T(8), 'orphan'),
    ],
    ledger: [doer('d1', T(2)), doer('d2', T(2, 1)), doer('d3', T(2, 2)), doer('d4', T(2, 3)), doer('d5', T(2, 4))],
    verdicts: [
      verdict('d1', 'green', 1), verdict('d2', 'red', 1), verdict('d3', 'green', 2),
      verdict('d4', 'green'), // no round recorded: cannot be called a first try
    ], // d5 never judged
  });
  const [a, b] = board(dir).runs;
  assert.deepEqual(a.defects, [{ ts: T(6), what: 'first' }, { ts: T(7), what: 'second' }]);
  assert.deepEqual(a.doer.first_try, { green: 1, judged: 2 });
  assert.equal(a.doer.green, 3);
  assert.deepEqual(b.defects, []);
  assert.deepEqual(b.doer.first_try, { green: 0, judged: 0 });
});

test('AC33: by_version aggregates quality, owner time and efficiency over closed runs', () => {
  const d1 = doer('d1', T(1, 30));
  const d2 = doer('d2', T(3, 2), 2000, 200);
  const d3 = doer('d3', T(3, 5), 3000, 300);
  const r1 = runner('r1', T(3, 6));
  const dir = repo({
    runs: [
      startEv('run-a', T(1)), endEv('run-a', T(2), 'green', { escalations: 2 }), // 60 min
      startEv('run-b', T(3)), endEv('run-b', T(3, 10), 'green', { escalations: 0 }), // 10 min
      startEv('run-c', T(5)), endEv('run-c', T(5, 20), 'red'), // 20 min, escalations not recorded
      startEv('run-d', T(8)), // open: d9's first-try green must not count
      defectEv('run-a', T(9), 'x'), defectEv('run-a', T(9, 1), 'y'),
    ],
    ledger: [
      orch(T(0), 1000), d1, orch(T(2, 30), 5000), d2, d3, r1, orch(T(4), 9000), orch(T(6), 20_000), doer('d9', T(8, 1)),
    ],
    verdicts: [verdict('d1', 'green', 1), verdict('d2', 'red', 1), verdict('d3', 'green', 2), verdict('d9', 'green', 1)],
  });
  const [v] = board(dir).by_version;
  assert.equal(v.runs, 4);
  assert.equal(v.closed, 3);
  close(v.green_rate, 2 / 3, 'green_rate');
  close(v.clean_green_rate, 1 / 3, 'clean_green_rate');
  assert.equal(v.first_try_rate, 0.5);
  assert.equal(v.defects, 2);
  assert.equal(v.escalations_per_run, 1);
  assert.equal(v.median_minutes, 20);
  close(v.usd_split.doer.low, (usd(d1) + usd(d2) + usd(d3)) / 3, 'split doer');
  close(v.usd_split.ops.low, usd(r1) / 3, 'split ops');
  close(v.usd_split.orchestrator.low, (usd(orch(T(0), 20_000)) - usd(orch(T(0), 1000))) / 3, 'split orchestrator');
  close(v.usd_split.doer.low + v.usd_split.ops.low + v.usd_split.orchestrator.low, v.usd_per_run.low, 'split sums to usd_per_run');
});

test('AC33: the median of an even count is the mean of the middle two', () => {
  const dir = repo({
    runs: [startEv('run-a', T(1)), endEv('run-a', T(1, 10)), startEv('run-b', T(2)), endEv('run-b', T(2, 30))],
  });
  assert.equal(board(dir).by_version[0].median_minutes, 20);
});

test('AC33: usd_split skips runs whose total is still pending, as usd_per_run does', () => {
  const d1 = doer('d1', T(2));
  const dir = repo({
    runs: [startEv('run-a', T(1)), endEv('run-a', T(3)), startEv('run-b', T(5)), endEv('run-b', T(7))],
    ledger: [d1, orch(T(4), 0), doer('d2', T(6), 9000, 900)], // run-b has no snapshot after its end
  });
  const [v] = board(dir).by_version;
  close(v.usd_split.doer.low, usd(d1), 'split doer');
  close(v.usd_per_run.low, usd(d1), 'usd_per_run');
});

test('AC33: a version with only open runs has null aggregates and zero defects', () => {
  const [v] = board(repo({ runs: [startEv('run-a', T(1))], ledger: [doer('d1', T(2))] })).by_version;
  for (const k of ['green_rate', 'clean_green_rate', 'first_try_rate', 'escalations_per_run', 'median_minutes', 'usd_per_run', 'usd_split']) {
    assert.equal(v[k], null, k);
  }
  assert.equal(v.defects, 0);
});

test('AC34: rows before the first recorded run are not unattributed', () => {
  const dir = repo({
    runs: [startEv('run-a', T(5)), endEv('run-a', T(6)), startEv('run-b', T(8)), endEv('run-b', T(9))],
    ledger: [doer('old1', T(1)), doer('old2', T(4, 59)), doer('gap', T(7)), doer('late', T(10))],
  });
  assert.equal(board(dir).unattributed_rows, 2);
});

test('AC34: with no runs recorded nothing is unattributed', () => {
  assert.equal(board(repo({ ledger: [doer('d1', T(1))] })).unattributed_rows, 0);
});

test('AC34: under --root the cutoff is the earliest run of any repo', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-score-root-'));
  repo({ runs: [startEv('run-a', T(3)), endEv('run-a', T(4))] }, path.join(root, 'a'));
  // b's own first run is at T(8): its T(5) row still counts, its T(2) row does not.
  repo({ runs: [startEv('run-b', T(8))], ledger: [doer('b1', T(2)), doer('b2', T(5))] }, path.join(root, 'b'));
  // c never opened a run: exactly at the cutoff counts.
  repo({ ledger: [doer('c1', T(2)), doer('c2', T(3))] }, path.join(root, 'c'));
  assert.equal(board(root, ['--root', root]).unattributed_rows, 2);
});

test('AC35: the human board prints quality, your time, efficiency in order and flags defects', () => {
  const dir = repo({
    runs: [
      startEv('run-a', T(1)), endEv('run-a', T(2), 'green', { escalations: 1 }),
      startEv('run-b', T(3)), endEv('run-b', T(4)),
      defectEv('run-a', T(5), 'x'),
    ],
  });
  const res = cli(dir, ['runs']);
  assert.equal(res.status, 0, res.stderr);
  const at = ['quality', 'your time', 'efficiency'].map((k) => res.stdout.indexOf(k));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], `group order wrong: ${at}`);
  const lineOf = (id) => res.stdout.split('\n').find((l) => l.startsWith(id));
  assert.match(lineOf('run-a'), /1 defect\b/);
  assert.doesNotMatch(lineOf('run-b'), /defect/);
});
