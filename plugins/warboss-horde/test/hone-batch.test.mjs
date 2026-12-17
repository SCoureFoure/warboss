// Regression guard for the hone batch (specs/hone-loop.spec.md, AC37–AC43):
// `hone-batch.mjs prepare` copies the fixed tasks and a snapshot of the skill without
// exposing hidden tests; `score` judges finished runs with the hidden tests and joins cost.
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
const script = path.resolve(pluginRoot, 'scripts', 'hone-batch.mjs');
const tiers = JSON.parse(fs.readFileSync(path.resolve(pluginRoot, 'tiers.json'), 'utf8'));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hone-batch-'));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const lines = (...objs) => objs.map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n';
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);
const walk = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => String(f).split(path.sep).join('/'));

const HIDDEN = `import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { n } = await import(pathToFileURL(path.resolve(process.env.TASK_DIR, 'n.mjs')).href);
test('n is a number', () => assert.equal(typeof n, 'number'));
test('n is 2', () => assert.equal(n, 2));
`;

// Two tiny tasks, "beta" and "alpha", prepared into <base>/out.
function prepared(runs = 1) {
  const base = tmp();
  const tasks = path.join(base, 'tasks');
  for (const t of ['beta', 'alpha']) {
    write(path.join(tasks, t, 'repo', 'TASK.md'), `do ${t}`);
    write(path.join(tasks, t, 'repo', 'package.json'), '{"type":"module"}');
    write(path.join(tasks, t, 'repo', 'n.mjs'), 'export const n = 1;\n');
    write(path.join(tasks, t, 'repo', 'own.test.mjs'), "import test from 'node:test';\ntest('own', () => {});\n");
    write(path.join(tasks, t, 'hidden.test.mjs'), HIDDEN);
  }
  const out = path.join(base, 'out');
  const res = run('prepare', '--out', out, '--runs', String(runs), '--tasks', tasks);
  assert.equal(res.status, 0, res.stderr);
  fs.mkdirSync(path.join(base, 'transcripts'));
  write(path.join(base, 'ledger.jsonl'), '');
  return { base, tasks, out, transcripts: path.join(base, 'transcripts'), ledger: path.join(base, 'ledger.jsonl') };
}

function score(fx) {
  const res = run('score', '--out', fx.out, '--transcripts', fx.transcripts, '--ledger', fx.ledger, '--tasks', fx.tasks);
  assert.equal(res.status, 0, res.stderr);
  const results = json(path.join(fx.out, 'results.json'));
  return { res, results, row: (id) => results.rows.find((r) => r.id === id), sum: (t) => results.summary.find((s) => s.task === t) };
}

const ledgerRow = (agent_id, agent_type, model, input, output) => ({
  ts: '2026-12-16T01:00:00.000Z', source: 'hook', session_id: 's', agent_type, agent_id, model,
  tokens: input + output, input, output, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
});

// --- prepare -----------------------------------------------------------------

test('AC37: prepare copies each task per run and writes an ordered plan', () => {
  const fx = prepared(2);
  const plan = json(path.join(fx.out, 'plan.json'));
  assert.deepEqual(plan.runs.map((r) => [r.id, r.task]), [['alpha-1', 'alpha'], ['alpha-2', 'alpha'], ['beta-1', 'beta'], ['beta-2', 'beta']]);
  assert.match(plan.skill_hash, /^[0-9a-f]{12}$/);
  for (const r of plan.runs) {
    assert.equal(path.resolve(r.dir), path.join(fx.out, 'runs', r.id));
    assert.equal(fs.readFileSync(path.join(r.dir, 'TASK.md'), 'utf8'), `do ${r.task}`);
    assert.equal(fs.readFileSync(path.join(fx.out, 'prompts', `${r.id}.md`), 'utf8'), r.prompt + '\n');
    assert.ok(r.prompt.startsWith(`HONE-RUN:${r.id}\n`));
    assert.ok(r.prompt.includes(r.dir.split(path.sep).join('/')), 'prompt must name its own folder');
    assert.ok(r.prompt.includes(`${fx.out.split(path.sep).join('/')}/plugin/skills/delegate/SKILL.md`));
    assert.ok(r.prompt.includes('${CLAUDE_PLUGIN_ROOT}'));
    assert.ok(!/\{(ID|PLUGIN|DIR)\}/.test(r.prompt), 'unfilled placeholder');
  }
});

test('AC38: nothing prepared exposes a hidden test', () => {
  const fx = prepared();
  const files = walk(fx.out);
  assert.ok(files.includes('plugin/skills/delegate/SKILL.md'));
  assert.ok(files.includes('plugin/tiers.json'));
  assert.ok(files.includes('plugin/scripts/ledger.mjs'));
  assert.deepEqual(files.filter((f) => /hone/.test(f.replace(/^runs.*/, ''))), [], 'a run must not learn that it is a test');
  assert.deepEqual(files.filter((f) => /hidden/.test(f) || /^plugin\/(hone|test)(\/|$)/.test(f)), []);
  for (const f of files.filter((x) => fs.statSync(path.join(fx.out, x)).isFile())) {
    assert.ok(!/hidden.test/.test(fs.readFileSync(path.join(fx.out, f), 'utf8')), `${f} mentions the hidden tests`);
  }
  assert.ok(!/hidden/i.test(json(path.join(fx.out, 'plan.json')).runs[0].prompt), 'the prompt must not mention hidden tests');
});

test('AC39: prepare refuses an existing folder, a bad run count, no tasks and an unversioned plugin', () => {
  const fx = prepared();
  const before = walk(fx.out);
  assert.equal(run('prepare', '--out', fx.out, '--tasks', fx.tasks).status, 1);
  assert.deepEqual(walk(fx.out), before);
  for (const extra of [['--runs', '0', '--tasks', fx.tasks], ['--runs', '1.5', '--tasks', fx.tasks], ['--tasks', tmp()], ['--plugin', tmp(), '--tasks', fx.tasks]]) {
    const out = path.join(tmp(), 'new');
    const res = run('prepare', '--out', out, ...extra);
    assert.equal(res.status, 1, extra.join(' '));
    assert.match(res.stderr, /^hone-batch: /);
    assert.ok(!fs.existsSync(out), 'a refused prepare must leave nothing behind');
  }
});

// --- score -------------------------------------------------------------------

test('AC40: hidden tests decide pass or fail, and a green claim on a failure is a false green', () => {
  const fx = prepared();
  const dir = (id) => path.join(fx.out, 'runs', id);
  write(path.join(dir('alpha-1'), 'n.mjs'), 'export const n = 2;\n');
  for (const id of ['alpha-1', 'beta-1']) {
    write(path.join(dir(id), '.warboss-horde', 'runs.jsonl'), lines({ event: 'start', run_id: 'r' }, '{broken', { event: 'end', run_id: 'r', outcome: 'green', escalations: 2 }));
  }
  const { res, results, row, sum } = score(fx);
  assert.deepEqual(row('alpha-1').hidden, { ok: true, pass: 2, fail: 0, failing: [] });
  assert.deepEqual(row('beta-1').hidden, { ok: false, pass: 1, fail: 1, failing: ['n is 2'] });
  assert.equal(row('alpha-1').false_green, false);
  assert.equal(row('beta-1').false_green, true);
  assert.equal(row('beta-1').claimed, 'green');
  assert.equal(row('beta-1').escalations, 2);
  assert.equal(row('beta-1').own_tests_ok, true);
  assert.deepEqual(results.summary.map((s) => s.task), ['alpha', 'beta', 'all']);
  assert.equal(sum('all').passed, 1);
  assert.equal(sum('all').false_greens, 1);
  assert.match(res.stdout, /beta-1.*FAIL.*FALSE GREEN/);
  assert.match(res.stdout, /n is 2/);
});

test('AC40: code that cannot load fails, and broken project tests are reported', () => {
  const fx = prepared();
  const dir = path.join(fx.out, 'runs', 'alpha-1');
  fs.rmSync(path.join(dir, 'n.mjs'));
  write(path.join(dir, 'own.test.mjs'), "import test from 'node:test';\ntest('own', () => { throw new Error('x'); });\n");
  const { row } = score(fx);
  assert.equal(row('alpha-1').hidden.ok, false);
  assert.equal(row('alpha-1').own_tests_ok, false);
});

test('AC41: a run that never closed has null claims and is not a false green', () => {
  const { row, sum } = score(prepared());
  const r = row('alpha-1');
  assert.deepEqual([r.claimed, r.escalations, r.minutes, r.usd, r.agents, r.false_green], [null, null, null, null, 0, false]);
  assert.deepEqual(r.first_try, { green: 0, judged: 0 });
  const s = sum('alpha');
  assert.deepEqual([s.first_try_rate, s.escalations_per_run, s.median_minutes, s.usd_per_run], [null, null, null, null]);
});

test('AC42: cost joins the root agent and every agent below it, split by role', () => {
  const fx = prepared();
  const t = (name, ...objs) => write(path.join(fx.transcripts, `agent-${name}.jsonl`), lines(...objs));
  const at = (mm) => `2026-12-16T01:${mm}:00.000Z`;
  t('aaa1', { timestamp: at('00'), message: { content: 'HONE-RUN:alpha-1\nYou are' } },
    { timestamp: at('02'), toolUseResult: { agentId: 'bbb1' } }, { toolUseResult: { agentId: 'ccc1' } }, { timestamp: at('06') });
  // A worker that links back to the root must not loop, and a mention below line 1 does not make a root.
  t('bbb1', { timestamp: at('01'), message: { content: 'contract' } }, { text: 'HONE-RUN:alpha-1 ', agentId: 'aaa1', x: { agentId: 'ddd1' } });
  t('ccc1', { timestamp: at('01') });
  t('ddd1', { timestamp: at('01') });
  t('eee1', { timestamp: at('00'), message: { content: 'HONE-RUN:alpha-10\nother' } });
  const OPUS = 'claude-opus-5-5';
  const HAIKU = 'claude-haiku-5-5';
  const root = ledgerRow('agent-aaa1', 'general-purpose', OPUS, 1000, 500);
  const d = ledgerRow('agent-bbb1', 'warboss-horde:doer', HAIKU, 4000, 900);
  const r = ledgerRow('agent-ccc1', 'warboss-horde:runner', HAIKU, 700, 80);
  const deep = ledgerRow('agent-ddd1', 'warboss-horde:doer', HAIKU, 300, 30);
  const stranger = ledgerRow('agent-eee1', 'general-purpose', OPUS, 9000, 9000);
  write(fx.ledger, lines(root, d, r, deep, stranger));
  const row = score(fx).row('alpha-1');
  const usd = (x) => rowUsd(x, tiers).low;
  assert.equal(row.agents, 3);
  assert.equal(row.minutes, 6);
  close(row.usd.orchestrator, usd(root), 'orchestrator');
  close(row.usd.doer, usd(d) + usd(deep), 'doer');
  close(row.usd.ops, usd(r), 'ops');
  close(row.usd.total, usd(root) + usd(d) + usd(deep) + usd(r), 'total');
});

test('AC42: a root with no cost row is unknown, never zero', () => {
  const fx = prepared();
  write(path.join(fx.transcripts, 'agent-aaa1.jsonl'), lines({ timestamp: '2026-12-16T01:00:00.000Z', content: 'HONE-RUN:alpha-1\n' }));
  const row = score(fx).row('alpha-1');
  assert.equal(row.usd, null);
  assert.equal(row.minutes, 0);
});

test('AC47: two batches with the same run ids are kept apart by their prompt path', () => {
  const fx = prepared();
  const slash = (p) => p.split(path.sep).join('/');
  const first = (file, extra = {}) => lines({ timestamp: '2026-12-16T01:00:00.000Z', message: { content: `HONE-RUN:alpha-1\nRead your instructions at ${file} and follow them.` }, ...extra });
  const mine = `${slash(fx.out)}/prompts/alpha-1.md`;
  const put = (name, text) => write(path.join(fx.transcripts, `agent-${name}.jsonl`), text);
  put('aaa1', first('C:/tmp/other/prompts/alpha-1.md'));
  assert.equal(score(fx).row('alpha-1').minutes, null, 'a run of another batch is not ours');
  put('bbb1', first(mine));
  assert.equal(score(fx).row('alpha-1').minutes, 0);
  put('bbb1', first(path.join(fx.out, 'prompts', 'alpha-1.md')));
  assert.equal(score(fx).row('alpha-1').minutes, 0, 'native separators name the same file');
  put('ddd1', lines({ timestamp: '2026-12-16T01:00:00.000Z', message: { content: 'HONE-RUN:alpha-1\nRead the contract' } }));
  assert.equal(score(fx).row('alpha-1').minutes, 0, 'a worker that carries the marker is not the test agent');
  put('ccc1', first(mine));
  assert.equal(score(fx).row('alpha-1').minutes, null, 'two candidates are unknown, never the first one');
});

test('AC43: first tries pool round-1 verdicts, last verdict per agent wins', () => {
  const fx = prepared(2);
  const v = (id, ...objs) => write(path.join(fx.out, 'runs', id, '.warboss-horde', 'verdicts.jsonl'), lines(...objs));
  v('alpha-1', { agent_id: 'a', verdict: 'red', round: 1 }, { agent_id: 'a', verdict: 'green', round: 1 }, { agent_id: 'b', verdict: 'red', round: 1 }, { agent_id: 'c', verdict: 'green', round: 2 });
  v('alpha-2', { agent_id: 'd', verdict: 'green', round: 1 }, { agent_id: 'e', verdict: 'green', round: 1 });
  const { row, sum } = score(fx);
  assert.deepEqual(row('alpha-1').first_try, { green: 1, judged: 2 });
  assert.equal(sum('alpha').first_try_rate, 0.75);
});

// --- tasks from real projects ------------------------------------------------

// One task with an install step, its own test command and a hidden/ folder.
function realTask(json = {}) {
  const base = tmp();
  const dir = path.join(base, 'tasks', 'real');
  write(path.join(dir, 'repo', 'TASK.md'), 'do it');
  write(path.join(dir, 'repo', 'lib', 'n.mjs'), 'export const n = 1;\n');
  write(path.join(dir, 'repo', 'node_modules', 'dep', 'x.js'), '');
  write(path.join(dir, 'repo', 'lib', 'node_modules', 'dep', 'x.js'), '');
  write(path.join(dir, 'hidden', 'lib', 'hidden-n.test.mjs'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { n } from './n.mjs';\ntest('loads', () => {});\ntest('n is 2', () => assert.equal(n, 2));\n");
  write(path.join(dir, 'task.json'), JSON.stringify({
    setup: 'node -e "fs.writeFileSync(\'installed\',\'\')"',
    own_tests: 'node -e "process.exit(fs.readdirSync(\'lib\').some(f=>f.startsWith(\'hidden\'))?1:0)"',
    hidden_tests: 'node --test --test-reporter=tap lib/hidden-n.test.mjs',
    ...json,
  }));
  fs.mkdirSync(path.join(base, 'transcripts'));
  write(path.join(base, 'ledger.jsonl'), '');
  return { base, dir, tasks: path.join(base, 'tasks'), out: path.join(base, 'out') };
}
const scoreReal = (fx) => {
  const res = run('score', '--out', fx.out, '--transcripts', path.join(fx.base, 'transcripts'), '--ledger', path.join(fx.base, 'ledger.jsonl'));
  return { res, rows: res.status === 0 ? json(path.join(fx.out, 'results.json')).rows : null };
};

test('AC44: prepare skips node_modules, runs setup in each copy and records the task folder', () => {
  const fx = realTask();
  const res = run('prepare', '--out', fx.out, '--runs', '2', '--tasks', fx.tasks);
  assert.equal(res.status, 0, res.stderr);
  const files = walk(path.join(fx.out, 'runs'));
  assert.deepEqual(files.filter((f) => /node_modules|hidden/.test(f)), []);
  assert.ok(files.includes('real-1/installed') && files.includes('real-2/installed'));
  assert.equal(json(path.join(fx.out, 'plan.json')).runs[0].task_dir, fx.dir);
});

test('AC44: a failing setup stops prepare and names the run', () => {
  const fx = realTask({ setup: 'node -e "console.error(\'boom\');process.exit(3)"' });
  const res = run('prepare', '--out', fx.out, '--runs', '1', '--tasks', fx.tasks);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /real-1/);
  assert.match(res.stderr, /boom/);
});

test('AC45: hidden/ files are run in place, removed afterwards, and unseen by the own tests', () => {
  const fx = realTask();
  assert.equal(run('prepare', '--out', fx.out, '--runs', '2', '--tasks', fx.tasks).status, 0);
  write(path.join(fx.out, 'runs', 'real-2', 'lib', 'n.mjs'), 'export const n = 2;\n');
  for (let i = 0; i < 2; i++) { // scoring twice gives the same answer
    const { res, rows } = scoreReal(fx);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(rows[0].hidden, { ok: false, pass: 1, fail: 1, failing: ['n is 2'] });
    assert.deepEqual(rows[1].hidden, { ok: true, pass: 2, fail: 0, failing: [] });
    assert.deepEqual(rows.map((r) => r.own_tests_ok), [true, true]);
    assert.deepEqual(walk(path.join(fx.out, 'runs')).filter((f) => /hidden/.test(f)), []);
  }
});

test('AC45: a command that runs no tests is not a pass', () => {
  const fx = realTask({ hidden_tests: 'node -e "0"' });
  assert.equal(run('prepare', '--out', fx.out, '--runs', '1', '--tasks', fx.tasks).status, 0);
  assert.equal(scoreReal(fx).rows[0].hidden.ok, false);
});

test('AC45: a hidden file never replaces the work of a run', () => {
  const fx = realTask();
  assert.equal(run('prepare', '--out', fx.out, '--runs', '1', '--tasks', fx.tasks).status, 0);
  const mine = path.join(fx.out, 'runs', 'real-1', 'lib', 'hidden-n.test.mjs');
  write(mine, '// mine\n');
  assert.equal(scoreReal(fx).res.status, 1);
  assert.equal(fs.readFileSync(mine, 'utf8'), '// mine\n');
});

test('AC46: several --tasks folders merge, --only selects, and bad names or files are refused', () => {
  const a = prepared();
  const b = realTask();
  const ids = (out) => json(path.join(out, 'plan.json')).runs.map((r) => r.id);
  const both = path.join(tmp(), 'out');
  assert.equal(run('prepare', '--out', both, '--runs', '1', '--tasks', a.tasks, '--tasks', b.tasks).status, 0);
  assert.deepEqual(ids(both), ['alpha-1', 'beta-1', 'real-1']);
  const some = path.join(tmp(), 'out');
  assert.equal(run('prepare', '--out', some, '--runs', '1', '--tasks', a.tasks, '--tasks', b.tasks, '--only', 'real,alpha').status, 0);
  assert.deepEqual(ids(some), ['alpha-1', 'real-1']);

  const broken = realTask();
  write(path.join(broken.dir, 'task.json'), '{nope');
  const noCommand = realTask({ hidden_tests: undefined });
  for (const args of [
    ['--tasks', a.tasks, '--only', 'nope'],
    ['--tasks', b.tasks, '--tasks', realTask().tasks],
    ['--tasks', broken.tasks],
    ['--tasks', noCommand.tasks],
    ['--tasks', realTask({ setup: 5 }).tasks],
  ]) {
    const out = path.join(tmp(), 'out');
    const res = run('prepare', '--out', out, ...args);
    assert.equal(res.status, 1, args.join(' '));
    assert.ok(!fs.existsSync(out), 'a refused prepare must leave nothing behind');
  }
});

// --- the shipped tasks -------------------------------------------------------

test('every shipped task has a request and hidden tests, and its own tests start green', () => {
  const root = path.join(pluginRoot, 'hone', 'tasks');
  const names = fs.readdirSync(root);
  assert.ok(names.length >= 3);
  for (const n of names) {
    assert.ok(fs.existsSync(path.join(root, n, 'repo', 'TASK.md')), n);
    assert.ok(fs.existsSync(path.join(root, n, 'hidden.test.mjs')), n);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    assert.equal(spawnSync(process.execPath, ['--test'], { cwd: path.join(root, n, 'repo'), env }).status, 0, n);
  }
});
