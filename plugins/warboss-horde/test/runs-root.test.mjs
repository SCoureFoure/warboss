// Regression guard for the hone-loop cross-repo board (specs/hone-loop.spec.md,
// AC21–AC29): `ledger.mjs runs --root <dir>` merges every repo's run board, while
// ledger rows stay attributed to runs of their own repo only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rowUsd } from '../scripts/cost-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const ledgerScript = path.resolve(pluginRoot, 'scripts', 'ledger.mjs');
const discoverModule = pathToFileURL(path.resolve(pluginRoot, 'scripts', 'discover.mjs')).href;
const tiers = JSON.parse(fs.readFileSync(path.resolve(pluginRoot, 'tiers.json'), 'utf8'));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-root-board-'));
const T = (hh, mm = 0) => `2026-12-16T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;

const row = (agent_type, agent_id, ts, input, output) => ({
  ts, source: 'hook', session_id: 's1', agent_type, agent_id, model: 'claude-haiku-4-5',
  tokens: input + output, input, output, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
});
const doer = (id, ts, input = 1000, output = 100) => row('warboss-horde:doer', id, ts, input, output);
const orch = (ts, input) => row('warboss-orchestrator', 'orchestrator-s1', ts, input, 0);
const startEv = (run_id, ts, skill_hash = 'aaaaaaaaaaaa') =>
  ({ event: 'start', run_id, ts, task: 't', plugin_version: '0.0.0', skill_hash });
const endEv = (run_id, ts, outcome = 'green') => ({ event: 'end', run_id, ts, outcome });

const usd = (r) => rowUsd(r, tiers).low;
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

// Write one repo's `.warboss-horde/` files; omitted files are not created.
function repo(root, name, { runs, ledger, verdicts }) {
  const dir = path.join(root, name, '.warboss-horde');
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, objs] of [['runs.jsonl', runs], ['ledger.jsonl', ledger], ['verdicts.jsonl', verdicts]]) {
    if (objs) fs.writeFileSync(path.join(dir, file), objs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  }
}

function cli(args, { env = {}, cwd = tmp() } = {}) {
  return spawnSync(process.execPath, [ledgerScript, ...args], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, WARBOSS_LEDGER: '', WARBOSS_VERDICTS: '', WARBOSS_RUNS: '', ...env },
  });
}

function board(root, opts) {
  const res = cli(['runs', '--root', root, '--json'], opts);
  assert.equal(res.status, 0, `runs --root failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('AC21: --root lists runs of every repo, ordered by start, each with its project', () => {
  const root = tmp();
  repo(root, 'a', { runs: [startEv('run-a1', T(1)), endEv('run-a1', T(2)), startEv('run-a2', T(7))] });
  repo(root, 'b/c', { runs: [startEv('run-c', T(4)), endEv('run-c', T(5))] });
  repo(root, '.', { runs: [startEv('run-top', T(6))] });
  assert.deepEqual(
    board(root).runs.map((r) => [r.run_id, r.project]),
    [['run-a1', 'a'], ['run-c', 'b/c'], ['run-top', '.'], ['run-a2', 'a']]
  );
});

test('AC22: rows match runs of their own repo only, even when windows overlap', () => {
  const root = tmp();
  repo(root, 'a', {
    runs: [startEv('run-a', T(1)), endEv('run-a', T(9))],
    ledger: [doer('a1', T(4))],
    verdicts: [{ ts: T(5), agent_id: 'a1', verdict: 'red', round: 1, cause: 'test_wrong' }],
  });
  repo(root, 'b', {
    runs: [startEv('run-b', T(3)), endEv('run-b', T(5))],
    ledger: [doer('b1', T(4)), doer('b2', T(4, 30)), doer('b3', T(8))],
  });
  const b = board(root);
  const by = Object.fromEntries(b.runs.map((r) => [r.run_id, r]));
  assert.equal(by['run-a'].doer.dispatches, 1);
  assert.equal(by['run-a'].doer.red, 1);
  assert.equal(by['run-a'].doer.causes.test_wrong, 1);
  assert.equal(by['run-b'].doer.dispatches, 2);
  assert.equal(by['run-b'].doer.red, 0);
  assert.equal(b.unattributed_rows, 1, 'b3 is inside run-a only, which is another repo');
});

test('AC23: by_version merges one skill_hash across repos', () => {
  const root = tmp();
  const da = doer('a1', T(2));
  const db = doer('b1', T(2), 3000, 300);
  const H = 'hhhhhhhhhhhh';
  repo(root, 'a', { runs: [startEv('run-a', T(1), H), endEv('run-a', T(3), 'green')], ledger: [da, orch(T(4), 0)] });
  repo(root, 'b', { runs: [startEv('run-b', T(1, 30), H), endEv('run-b', T(3), 'red')], ledger: [db, orch(T(4), 0)] });
  const b = board(root);
  assert.equal(b.by_version.length, 1);
  const v = b.by_version[0];
  assert.equal(v.skill_hash, H);
  assert.equal(v.runs, 2);
  assert.equal(v.closed, 2);
  assert.equal(v.green, 1);
  assert.equal(v.green_rate, 0.5);
  close(v.usd_per_run.low, (usd(da) + usd(db)) / 2, 'usd_per_run');
});

test('AC24: a repo without runs.jsonl adds unattributed rows; one without a ledger keeps its runs', () => {
  const root = tmp();
  repo(root, 'ledger-only', { ledger: [doer('x1', T(2)), doer('x2', T(3)), orch(T(4), 100)] });
  repo(root, 'runs-only', { runs: [startEv('run-r', T(1))] });
  const b = board(root);
  assert.equal(b.unattributed_rows, 2);
  assert.deepEqual(b.runs.map((r) => [r.run_id, r.doer.dispatches]), [['run-r', 0]]);
});

for (const [label, args] of [
  ['--file', (root) => ['runs', '--root', root, '--file', path.join(root, 'l.jsonl')]],
  ['--runs', (root) => ['runs', '--root', root, '--runs', path.join(root, 'r.jsonl')]],
  ['--verdicts', (root) => ['runs', '--root', root, '--verdicts', path.join(root, 'v.jsonl')]],
  ['no value', () => ['runs', '--root']],
  ['a missing directory', (root) => ['runs', '--root', path.join(root, 'nope')]],
  ['a plain file', (root) => {
    fs.writeFileSync(path.join(root, 'f'), '');
    return ['runs', '--root', path.join(root, 'f')];
  }],
  ['run start', (root) => ['run', 'start', '{"task":"t1"}', '--root', root]],
  ['summary', (root) => ['summary', '--root', root]],
]) {
  test(`AC25: --root with ${label} is refused`, () => {
    const root = tmp();
    const cwd = tmp();
    const res = cli(args(root), { cwd });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /^ledger: .*--root/);
    assert.deepEqual(fs.readdirSync(cwd), [], 'nothing may be written');
  });
}

test('AC26: env file overrides are ignored under --root', () => {
  const root = tmp();
  const other = tmp();
  repo(root, 'a', {
    runs: [startEv('run-a', T(1)), endEv('run-a', T(3))],
    ledger: [doer('a1', T(2))],
    verdicts: [{ ts: T(2), agent_id: 'a1', verdict: 'green', round: 1 }],
  });
  repo(other, '.', { runs: [startEv('run-other', T(1))], ledger: [], verdicts: [] });
  const at = (f) => path.join(other, '.warboss-horde', f);
  const b = board(root, {
    env: { WARBOSS_RUNS: at('runs.jsonl'), WARBOSS_LEDGER: at('ledger.jsonl'), WARBOSS_VERDICTS: at('verdicts.jsonl') },
  });
  assert.deepEqual(b.runs.map((r) => r.run_id), ['run-a']);
  assert.equal(b.runs[0].doer.green, 1);
});

test('AC27: the human board shows the project on each run line', () => {
  const root = tmp();
  repo(root, 'alpha', { runs: [startEv('run-a', T(1))] });
  repo(root, 'beta', { runs: [startEv('run-b', T(2))] });
  const res = cli(['runs', '--root', root]);
  assert.equal(res.status, 0, res.stderr);
  const lineOf = (id) => res.stdout.split('\n').find((l) => l.includes(id)) || '';
  assert.match(lineOf('run-a'), /alpha/);
  assert.match(lineOf('run-b'), /beta/);
});

test('AC27: the human board with no runs under the root says so and exits 0', () => {
  const res = cli(['runs', '--root', tmp()]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /no runs recorded/);
});

test('AC28: discovery skips vendored, git, worktree and nested horde directories', async () => {
  const { discoverHordes } = await import(discoverModule);
  const root = tmp();
  for (const d of ['z', 'a/b', 'node_modules/p', '.git/p', '.worktrees/p', 'worktrees/p', 'z/.warboss-horde/out']) {
    fs.mkdirSync(path.join(root, d, '.warboss-horde'), { recursive: true });
  }
  assert.deepEqual(discoverHordes(root), [
    { project: 'a/b', dir: path.join(root, 'a', 'b'), hordeDir: path.join(root, 'a', 'b', '.warboss-horde') },
    { project: 'z', dir: path.join(root, 'z'), hordeDir: path.join(root, 'z', '.warboss-horde') },
  ]);
});

test('AC29: without --root the board reads the current repo and runs carry no project', () => {
  const root = tmp();
  repo(root, '.', { runs: [startEv('run-here', T(1))] });
  repo(root, 'sub', { runs: [startEv('run-sub', T(2))] });
  const res = cli(['runs', '--json'], { cwd: root });
  assert.equal(res.status, 0, res.stderr);
  const b = JSON.parse(res.stdout);
  assert.deepEqual(b.runs.map((r) => r.run_id), ['run-here']);
  assert.ok(!('project' in b.runs[0]));
});
