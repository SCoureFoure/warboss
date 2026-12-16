// Regression guard for the hone-loop phase-1 run ledger (specs/hone-loop.spec.md,
// AC1–AC19): `ledger.mjs run start|end|status`, `ledger.mjs runs [--json]`, and
// `run-stamp.mjs versionStamp`. Runs are explicit events in runs.jsonl; ledger rows
// are attributed to a run by time window; the orchestrator's cost is the delta of
// its cumulative snapshots across the window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rowUsd } from '../scripts/cost-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const ledgerScript = path.resolve(pluginRoot, 'scripts', 'ledger.mjs');
const stampModule = pathToFileURL(path.resolve(pluginRoot, 'scripts', 'run-stamp.mjs')).href;
const tiers = JSON.parse(fs.readFileSync(path.resolve(pluginRoot, 'tiers.json'), 'utf8'));
const pluginVersion = JSON.parse(
  fs.readFileSync(path.resolve(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')
).version;

const HAIKU = 'claude-haiku-4-5';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-runs-'));
  return {
    dir,
    ledger: path.join(dir, 'ledger.jsonl'),
    verdicts: path.join(dir, 'verdicts.jsonl'),
    runs: path.join(dir, 'runs.jsonl'),
  };
}

function cli(fx, args, extra = []) {
  return spawnSync(
    process.execPath,
    [ledgerScript, ...args, '--file', fx.ledger, '--verdicts', fx.verdicts, '--runs', fx.runs, ...extra],
    { encoding: 'utf8', env: { ...process.env, WARBOSS_LEDGER: '', WARBOSS_VERDICTS: '', WARBOSS_RUNS: '' } }
  );
}

const readLines = (file) =>
  fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
    : [];

const runsText = (fx) => (fs.existsSync(fx.runs) ? fs.readFileSync(fx.runs, 'utf8') : '');

const writeLines = (file, objs) => fs.writeFileSync(file, objs.map((o) => JSON.stringify(o)).join('\n') + '\n');

// Ledger row builders. Fixed ISO timestamps on one day so lexical compare = time order.
const T = (hh, mm = 0) => `2026-12-16T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;

const doer = (id, ts, input = 1000, output = 100) => ({
  ts, source: 'hook', session_id: 's1', agent_type: 'warboss-horde:doer', agent_id: id, model: HAIKU,
  tokens: input + output, input, output, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
});
const runner = (id, ts, input = 500, output = 50) => ({ ...doer(id, ts, input, output), agent_type: 'warboss-horde:runner' });
const orch = (ts, input, output = 0) => ({
  ts, source: 'hook', session_id: 's1', agent_type: 'warboss-orchestrator', agent_id: 'orchestrator-s1',
  model: HAIKU, tokens: input + output, input, output, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
});

const usd = (row) => rowUsd(row, tiers).low;
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

const startEv = (run_id, ts, task = 't', skill_hash = 'aaaaaaaaaaaa') =>
  ({ event: 'start', run_id, ts, task, plugin_version: '0.0.0', skill_hash });
const endEv = (run_id, ts, outcome = 'green', extra = {}) => ({ event: 'end', run_id, ts, outcome, ...extra });

function board(fx) {
  const res = cli(fx, ['runs', '--json']);
  assert.equal(res.status, 0, `runs --json failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}
const runOf = (b, id) => {
  const r = b.runs.find((x) => x.run_id === id);
  assert.ok(r, `run ${id} missing from board`);
  return r;
};

// --- run start / end / status ------------------------------------------------

test('AC1: run start records one stamped start event', () => {
  const fx = fixture();
  const res = cli(fx, ['run', 'start', '{"task":"t1"}']);
  assert.equal(res.status, 0, res.stderr);
  const ev = readLines(fx.runs);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event, 'start');
  assert.match(ev[0].run_id, /^run-/);
  assert.ok(res.stdout.includes(ev[0].run_id), 'stdout must print the run_id');
  assert.equal(ev[0].task, 't1');
  assert.ok(!Number.isNaN(Date.parse(ev[0].ts)), 'ts must be ISO');
  assert.equal(ev[0].plugin_version, pluginVersion);
  assert.match(ev[0].skill_hash, /^[0-9a-f]{12}$/);
});

test('AC1: skill_hash is sha256 of the LF-normalized delegate SKILL.md, first 12 hex', () => {
  const fx = fixture();
  cli(fx, ['run', 'start', '{"task":"t1"}']);
  const text = fs.readFileSync(path.resolve(pluginRoot, 'skills', 'delegate', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const want = crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
  assert.equal(readLines(fx.runs)[0].skill_hash, want);
});

for (const [label, payload] of [
  ['missing task', '{}'],
  ['non-string task', '{"task":5}'],
  ['empty task', '{"task":""}'],
  ['invalid JSON', '{task'],
]) {
  test(`AC2: run start rejects ${label}`, () => {
    const fx = fixture();
    const res = cli(fx, ['run', 'start', payload]);
    assert.equal(res.status, 1);
    assert.equal(runsText(fx), '');
  });
}

test('AC3: run start while a run is open exits 1, names it, appends nothing', () => {
  const fx = fixture();
  assert.equal(cli(fx, ['run', 'start', '{"task":"t1"}']).status, 0);
  const before = runsText(fx);
  const openId = readLines(fx.runs)[0].run_id;
  const res = cli(fx, ['run', 'start', '{"task":"t2"}']);
  assert.equal(res.status, 1);
  assert.ok(res.stderr.includes(openId), 'stderr must name the open run');
  assert.equal(runsText(fx), before);
});

test('AC4: run end closes the open run with outcome and escalations', () => {
  const fx = fixture();
  cli(fx, ['run', 'start', '{"task":"t1"}']);
  const res = cli(fx, ['run', 'end', '{"outcome":"green","escalations":2}']);
  assert.equal(res.status, 0, res.stderr);
  const ev = readLines(fx.runs);
  assert.equal(ev.length, 2);
  assert.equal(ev[1].event, 'end');
  assert.equal(ev[1].run_id, ev[0].run_id);
  assert.equal(ev[1].outcome, 'green');
  assert.equal(ev[1].escalations, 2);
  assert.ok(!Number.isNaN(Date.parse(ev[1].ts)));
});

test('AC5: run end with no runs file exits 1 and appends nothing', () => {
  const fx = fixture();
  const res = cli(fx, ['run', 'end', '{"outcome":"green"}']);
  assert.equal(res.status, 1);
  assert.equal(runsText(fx), '');
});

test('AC5: run end when every run is already ended exits 1 and appends nothing', () => {
  const fx = fixture();
  cli(fx, ['run', 'start', '{"task":"t1"}']);
  cli(fx, ['run', 'end', '{"outcome":"red"}']);
  const before = runsText(fx);
  const res = cli(fx, ['run', 'end', '{"outcome":"green"}']);
  assert.equal(res.status, 1);
  assert.equal(runsText(fx), before);
});

for (const [label, payload] of [
  ['outcome outside the enum', '{"outcome":"done"}'],
  ['missing outcome', '{}'],
  ['negative escalations', '{"outcome":"green","escalations":-1}'],
  ['fractional escalations', '{"outcome":"green","escalations":1.5}'],
  ['string escalations', '{"outcome":"green","escalations":"2"}'],
  ['invalid JSON', '{outcome'],
]) {
  test(`AC6: run end rejects ${label} and the run stays open`, () => {
    const fx = fixture();
    cli(fx, ['run', 'start', '{"task":"t1"}']);
    const before = runsText(fx);
    const res = cli(fx, ['run', 'end', payload]);
    assert.equal(res.status, 1);
    assert.equal(runsText(fx), before);
    assert.equal(cli(fx, ['run', 'end', '{"outcome":"abandoned"}']).status, 0, 'a valid end must still close it');
  });
}

test('AC7: start after end opens a new run with a different run_id', () => {
  const fx = fixture();
  assert.equal(cli(fx, ['run', 'start', '{"task":"t1"}']).status, 0);
  assert.equal(cli(fx, ['run', 'end', '{"outcome":"green"}']).status, 0);
  assert.equal(cli(fx, ['run', 'start', '{"task":"t2"}']).status, 0);
  const starts = readLines(fx.runs).filter((e) => e.event === 'start');
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0].run_id, starts[1].run_id);
});

test('run status prints the open run, or "no open run"; exit 0 both ways', () => {
  const fx = fixture();
  const none = cli(fx, ['run', 'status']);
  assert.equal(none.status, 0);
  assert.match(none.stdout, /no open run/);
  cli(fx, ['run', 'start', '{"task":"t1"}']);
  const open = cli(fx, ['run', 'status']);
  assert.equal(open.status, 0);
  assert.ok(open.stdout.includes(readLines(fx.runs)[0].run_id));
});

// --- version stamp -----------------------------------------------------------

function fakeRoot(skillText, version = '9.9.9') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-root-'));
  if (version !== null) {
    fs.mkdirSync(path.join(root, '.claude-plugin'));
    fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ version }));
  }
  if (skillText !== null) {
    fs.mkdirSync(path.join(root, 'skills', 'delegate'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', 'delegate', 'SKILL.md'), skillText);
  }
  return root;
}

test('AC8: skill_hash ignores line endings and tracks content', async () => {
  const { versionStamp } = await import(stampModule);
  const lf = versionStamp(fakeRoot('a\nb\n'));
  const crlf = versionStamp(fakeRoot('a\r\nb\r\n'));
  const edited = versionStamp(fakeRoot('a\nc\n'));
  assert.match(lf.skill_hash, /^[0-9a-f]{12}$/);
  assert.equal(lf.plugin_version, '9.9.9');
  assert.equal(crlf.skill_hash, lf.skill_hash);
  assert.notEqual(edited.skill_hash, lf.skill_hash);
});

test('AC9: versionStamp returns nulls when a source file is missing', async () => {
  const { versionStamp } = await import(stampModule);
  assert.equal(versionStamp(fakeRoot(null)).skill_hash, null);
  assert.equal(versionStamp(fakeRoot('x', null)).plugin_version, null);
});

for (const [label, root] of [
  ['SKILL.md', () => fakeRoot(null)],
  ['plugin.json', () => fakeRoot('x', null)],
]) {
  test(`AC9: run start refuses when ${label} is missing`, () => {
    const fx = fixture();
    const res = cli(fx, ['run', 'start', '{"task":"t1"}'], ['--plugin-root', root()]);
    assert.equal(res.status, 1);
    assert.equal(runsText(fx), '');
  });
}

// --- runs board --------------------------------------------------------------

test('AC10: rows are attributed by time window; later outside rows are unattributed', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [doer('d0', T(0)), doer('d2', T(2)), doer('d4', T(4)), orch(T(5), 100)]);
  const b = board(fx);
  assert.equal(runOf(b, 'run-a').doer.dispatches, 1);
  assert.equal(b.unattributed_rows, 1, 'd4 only: d0 predates the first recorded run');
});

test('AC11: window bounds are inclusive', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [doer('d1', T(1)), doer('d3', T(3))]);
  const b = board(fx);
  assert.equal(runOf(b, 'run-a').doer.dispatches, 2);
  assert.equal(b.unattributed_rows, 0);
});

test('AC12: doer verdicts join into green, red and causes', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [doer('d1', T(2)), doer('d2', T(2, 30))]);
  writeLines(fx.verdicts, [
    { ts: T(2, 10), agent_id: 'd1', verdict: 'green', round: 1 },
    { ts: T(2, 40), agent_id: 'd2', verdict: 'red', round: 1, cause: 'under_decided' },
  ]);
  const r = runOf(board(fx), 'run-a');
  assert.equal(r.doer.green, 1);
  assert.equal(r.doer.red, 1);
  assert.equal(r.doer.causes.under_decided, 1);
});

test('AC13: runner rows count as ops cost, not doer dispatches', () => {
  const fx = fixture();
  const d = doer('d1', T(2));
  const rn = runner('r1', T(2, 30));
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [d, rn]);
  const r = runOf(board(fx), 'run-a');
  assert.equal(r.doer.dispatches, 1);
  close(r.usd.doer.low, usd(d), 'usd.doer');
  close(r.usd.ops.low, usd(rn), 'usd.ops');
});

test('AC14: orchestrator cost is first-snapshot-after-end minus last-snapshot-before-start', () => {
  const fx = fixture();
  const a = orch(T(0), 10_000);
  const b = orch(T(2), 30_000);
  const c = orch(T(4), 70_000);
  const d = doer('d1', T(2, 30));
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [a, b, d, c, orch(T(6), 200_000)]);
  const r = runOf(board(fx), 'run-a');
  close(r.usd.orchestrator.low, usd(c) - usd(a), 'usd.orchestrator');
  close(r.usd.total.low, usd(d) + usd(c) - usd(a), 'usd.total');
});

test('AC15: a missing baseline snapshot counts as zero', () => {
  const fx = fixture();
  const c = orch(T(4), 70_000);
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [orch(T(2), 30_000), c]);
  close(runOf(board(fx), 'run-a').usd.orchestrator.low, usd(c), 'usd.orchestrator');
});

test('AC16: no orchestrator snapshot at or after end leaves orchestrator and total pending (null)', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [orch(T(0), 10_000), orch(T(2), 30_000), doer('d1', T(2))]);
  const r = runOf(board(fx), 'run-a');
  assert.equal(r.usd.orchestrator, null);
  assert.equal(r.usd.total, null);
});

test('AC16: a closed run with no orchestrator snapshot since start is pending, never zero', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3))]);
  writeLines(fx.ledger, [orch(T(0), 10_000), doer('d1', T(2))]);
  const r = runOf(board(fx), 'run-a');
  assert.equal(r.usd.orchestrator, null);
  assert.equal(r.usd.total, null);
  close(r.usd.doer.low, usd(doer('d1', T(2))), 'usd.doer still reported');
});

test('AC17: an open run has no upper bound and null outcome, orchestrator and total', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1))]);
  writeLines(fx.ledger, [doer('d1', T(2)), doer('d9', T(9)), orch(T(10), 50_000)]);
  const r = runOf(board(fx), 'run-a');
  assert.equal(r.ended, null);
  assert.equal(r.outcome, null);
  assert.equal(r.usd.orchestrator, null);
  assert.equal(r.usd.total, null);
  assert.equal(r.doer.dispatches, 2);
});

test('AC18: by_version groups by skill_hash; rate and mean over closed runs only', () => {
  const fx = fixture();
  const d1 = doer('d1', T(2));
  const d2 = doer('d2', T(5), 3000, 300);
  writeLines(fx.runs, [
    startEv('run-a', T(1), 't', 'hhhhhhhhhhhh'), endEv('run-a', T(3), 'green'),
    startEv('run-b', T(4), 't', 'hhhhhhhhhhhh'), endEv('run-b', T(6), 'red'),
    startEv('run-c', T(8), 't', 'hhhhhhhhhhhh'),
    startEv('run-x', T(20), 't', 'xxxxxxxxxxxx'),
  ]);
  // Orchestrator: no baseline; first snapshot after run-a end at T(3,30) = 0 tokens,
  // after run-b end at T(7) = 0 tokens, so each closed run's total is its doer cost.
  writeLines(fx.ledger, [d1, orch(T(3, 30), 0), d2, orch(T(7), 0)]);
  const b = board(fx);
  const h = b.by_version.find((v) => v.skill_hash === 'hhhhhhhhhhhh');
  assert.ok(h, 'hash hhhhhhhhhhhh missing from by_version');
  assert.equal(h.runs, 3);
  assert.equal(h.closed, 2);
  assert.equal(h.green, 1);
  assert.equal(h.green_rate, 0.5);
  close(h.usd_per_run.low, (usd(d1) + usd(d2)) / 2, 'usd_per_run');
  const x = b.by_version.find((v) => v.skill_hash === 'xxxxxxxxxxxx');
  assert.equal(x.green_rate, null);
  assert.equal(x.usd_per_run, null);
});

test('AC19: the human board prints every run_id', () => {
  const fx = fixture();
  writeLines(fx.runs, [startEv('run-a', T(1)), endEv('run-a', T(3)), startEv('run-b', T(4))]);
  writeLines(fx.ledger, [doer('d1', T(2))]);
  const res = cli(fx, ['runs']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes('run-a'));
  assert.ok(res.stdout.includes('run-b'));
});

test('AC19: the human board with no runs file says so and exits 0', () => {
  const fx = fixture();
  writeLines(fx.ledger, [doer('d1', T(2))]);
  const res = cli(fx, ['runs']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /no runs recorded/);
});
