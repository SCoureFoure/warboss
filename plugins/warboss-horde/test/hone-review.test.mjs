// Regression guard for the hone skill's evidence and comparison (specs/hone-loop.spec.md, AC50-AC56).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(plugin, 'scripts', 'hone-review.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-hone-review-'));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: tmp() });
const lines = (...xs) => xs.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n';
const T = (d, h = 0) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
const ok = (res) => (assert.equal(res.status, 0, res.stderr), JSON.parse(res.stdout));

function fixture() {
  const root = tmp();
  const put = (repo, file, text) => {
    const f = path.join(root, repo, '.warboss-horde', file);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  put('a', 'verdicts.jsonl', lines(
    { ts: T(1), agent_id: 'old', verdict: 'red', round: 1, cause: 'test_wrong', note: 'before the last review' },
    { ts: T(10), agent_id: 'a1', verdict: 'red', round: 1, cause: 'test_wrong', slice: 's1', note: 'bound never measured' },
    '{broken',
    { ts: T(11), agent_id: 'a2', verdict: 'red', round: 1, cause: 'worker_miss', slice: 's2' },
    { ts: T(12), agent_id: 'a2', verdict: 'green', round: 1, slice: 's2' },
    { ts: T(12, 1), agent_id: 'a3', verdict: 'green', round: 2 },
  ));
  put('a', 'runs.jsonl', lines(
    { event: 'start', run_id: 'r1', ts: T(10), task: 'job' }, { event: 'end', run_id: 'r1', ts: T(12), outcome: 'green' },
    { event: 'defect', run_id: 'r1', ts: T(13), what: 'button dead' },
    { event: 'start', run_id: 'r2', ts: T(14), task: 'open' },
  ));
  put('b', 'verdicts.jsonl', lines({ ts: T(9), agent_id: 'b1', verdict: 'red', round: 1, cause: 'under_decided', slice: 's3' }));
  const log = path.join(root, 'decisions.jsonl');
  fs.writeFileSync(log, lines(
    { ts: T(6), reviewed: T(5), change: 'x', decision: 'rejected', why: 'slower' },
    { ts: T(8), reviewed: T(4), change: 'y', decision: 'kept', why: 'faster' },
  ));
  return { root, log };
}

test('AC50: review covers every repo since the last reviewed time, last verdict per agent', () => {
  const { root, log } = fixture();
  const r = ok(run('review', '--root', root, '--log', log, '--json'));
  assert.equal(r.since, T(5), 'the newest reviewed time, not the newest decision time');
  assert.ok(r.reviewed > r.since);
  assert.deepEqual(r.projects, ['a', 'b']);
  assert.equal(r.runs_closed, 1);
  assert.deepEqual(r.first_try, { green: 1, judged: 3 });
  assert.deepEqual(r.reds, { total: 2, without_note: 1, by_cause: { test_wrong: 1, under_decided: 1 } });
  assert.deepEqual(r.notes, [{ ts: T(10), project: 'a', slice: 's1', cause: 'test_wrong', note: 'bound never measured' }]);
  assert.deepEqual(r.defects, [{ ts: T(13), project: 'a', task: 'job', what: 'button dead' }]);
  assert.deepEqual(r.decisions.map((d) => d.change), ['x', 'y']);
});

test('AC51: --since overrides the log, a missing log means everything, bad input is refused', () => {
  const { root, log } = fixture();
  assert.equal(ok(run('review', '--root', root, '--log', log, '--since', T(11), '--json')).reds.total, 0);
  const all = ok(run('review', '--root', root, '--log', path.join(root, 'none.jsonl'), '--json'));
  assert.equal(all.since, null);
  assert.equal(all.reds.total, 3);
  const text = run('review', '--root', root, '--log', log);
  assert.equal(text.status, 0);
  for (const s of ['bound never measured', 'button dead', 'rejected', 'without a note: 1', 'reviewed ']) assert.ok(text.stdout.includes(s), s);
  for (const args of [['review'], ['review', '--root', path.join(root, 'nope')], ['review', '--root', root, '--since', 'monday'], ['nope'], []]) {
    const res = run(...args);
    assert.equal(res.status, 1, args.join(' '));
    assert.match(res.stderr, /^hone-review: /);
  }
});

test('AC52: decide appends one complete decision and refuses an incomplete one', () => {
  const { log } = fixture();
  const good = { reviewed: T(15), change: 'z', decision: 'deferred', why: 'too rare' };
  assert.equal(run('decide', JSON.stringify(good), '--log', log).status, 0);
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 3);
  const { ts, ...rest } = rows[2];
  assert.ok(!Number.isNaN(Date.parse(ts)));
  assert.deepEqual(rest, good);
  for (const bad of [{ ...good, reviewed: 'soon' }, { ...good, change: ' ' }, { ...good, decision: 'maybe' }, { ...good, why: undefined }]) {
    assert.equal(run('decide', JSON.stringify(bad), '--log', log).status, 1, JSON.stringify(bad));
  }
  assert.equal(run('decide', '{nope', '--log', log).status, 1);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);
});

// Runs as [passed, minutes, dollars, falseGreen?]
function results(tasks) {
  const rows = Object.entries(tasks).flatMap(([task, runs]) => runs.map(([pass, minutes, usd, fg = false], i) => ({
    id: `${task}-${i + 1}`, task, hidden: { ok: pass }, false_green: fg, minutes, usd: usd === null ? null : { total: usd },
    escalations: 2, first_try: { green: 1, judged: 2 },
  })));
  const f = path.join(tmp(), 'results.json');
  fs.writeFileSync(f, JSON.stringify({ skill_hash: 'h', rows }));
  return f;
}
const compare = (base, next) => ok(run('compare', '--base', results(base), '--new', results(next), '--json'));
const B = [[true, 7, 2.2], [true, 8, 2.3], [true, 6, 1.9]];

test('AC53: each measure is judged alone, and overlapping ranges are unclear', () => {
  const r = compare({ j: B, gone: B }, { j: [[true, 13, 2.1], [true, 12, 2.6], [true, 11, 2.0]], extra: B });
  assert.equal(r.tasks.length, 1);
  const [j] = r.tasks;
  assert.deepEqual([j.task, j.quality, j.time, j.cost], ['j', 'same', 'worse', 'unclear']);
  assert.deepEqual([j.base.median_minutes, j.new.median_minutes, j.base.runs, j.base.passed], [7, 12, 3, 3]);
  assert.ok(Math.abs(j.base.usd_per_run - 6.4 / 3) < 1e-9);
  assert.deepEqual([j.new.escalations_per_run, j.new.first_try_rate], [2, 0.5]);
  assert.deepEqual(r.skipped, ['extra', 'gone']);
  assert.equal(r.suggestion, 'reject');
});

test('AC54: the suggestion follows quality, then time, then cost', () => {
  const cases = [
    ['cheaper and faster never buys back quality', [[true, 1, 1], [false, 1, 1], [true, 1, 1]], 'reject'],
    ['a new false green is a quality loss', [[true, 1, 1], [true, 1, 1], [true, 1, 1, true]], 'reject'],
    ['slower is refused even when cheaper', [[true, 20, 1], [true, 21, 1], [true, 22, 1]], 'reject'],
    ['clearly cheaper, time unclear', [[true, 7, 1], [true, 8, 1.1], [true, 6, 1.2]], 'keep'],
    ['clearly faster, cost unclear', [[true, 3, 2.0], [true, 4, 2.3], [true, 5, 2.1]], 'keep'],
    ['faster but dearer is the owner\'s call', [[true, 3, 4], [true, 4, 4], [true, 5, 4]], 'owner'],
    ['dearer and nothing better', [[true, 7, 4], [true, 8, 4], [true, 6, 4]], 'reject'],
    ['no clear gain', B, 'reject'],
    ['an unknown cost is never a gain', [[true, 3, null], [true, 4, 1], [true, 5, 1]], 'owner'],
  ];
  for (const [name, next, want] of cases) {
    const r = compare({ j: B }, { j: next });
    assert.equal(r.suggestion, want, name);
    assert.ok(r.reason.length > 0, name);
  }
  const weak = [[false, 7, 2], [true, 7, 2], [true, 7, 2]];
  assert.equal(compare({ j: weak }, { j: B }).suggestion, 'owner', 'three runs cannot prove a quality gain');
  assert.equal(compare({ j: B, k: B }, { j: [[true, 1, 1]], k: [[false, 1, 1]] }).suggestion, 'reject', 'one worse job decides');
  assert.equal(compare({ j: B, k: B }, { j: [[true, 1, 1]], k: B }).suggestion, 'keep');
});

test('AC54: compare refuses unreadable results and results with no job in common', () => {
  const f = results({ j: B });
  assert.equal(run('compare', '--base', f).status, 1);
  assert.equal(run('compare', '--base', f, '--new', path.join(tmp(), 'no.json')).status, 1);
  assert.equal(run('compare', '--base', f, '--new', results({ k: B })).status, 1);
  const text = run('compare', '--base', f, '--new', f);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /suggestion: reject/);
});

test('AC55: the shipped decision log is complete', () => {
  const rows = fs.readFileSync(path.join(plugin, 'hone', 'decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(rows.length >= 3);
  for (const r of rows) {
    assert.ok(!Number.isNaN(Date.parse(r.ts)) && !Number.isNaN(Date.parse(r.reviewed)));
    assert.ok(['kept', 'rejected', 'deferred', 'nothing'].includes(r.decision) && r.change && r.why);
  }
});

test('AC56: the hone skill asks before spending, tests a copy and never uses the API', () => {
  const skill = fs.readFileSync(path.join(plugin, 'skills', 'hone', 'SKILL.md'), 'utf8');
  for (const re of [
    /quality, then the user's time, then cost/, /at most three/, /Start nothing before the user approves/,
    /Never edit the live skill to test it/, /not the API/, /The user decides/, /never commit it or its results/,
    /hone-review\.mjs" review/, /hone-review\.mjs" compare/, /hone-review\.mjs" decide/, /hone-batch\.mjs" prepare/, /hone-batch\.mjs" score/,
  ]) assert.match(skill, re);
});
