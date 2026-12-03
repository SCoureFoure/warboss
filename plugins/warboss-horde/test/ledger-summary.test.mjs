// Regression guard for `ledger.mjs summary | advise | annotate latest`
// (specs/cost-ledger.spec.md AC15-AC21). Dollar figures are hand-computed from
// the official price sheet; the boards must price rows at READ time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ledger = path.resolve(here, '..', 'scripts', 'ledger.mjs');
const tiers = path.resolve(here, '..', 'tiers.json');

function tmpFiles(rows, verdicts = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warboss-summary-'));
  const L = path.join(dir, 'ledger.jsonl');
  const V = path.join(dir, 'verdicts.jsonl');
  fs.writeFileSync(L, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  fs.writeFileSync(V, verdicts.map((r) => JSON.stringify(r)).join('\n') + (verdicts.length ? '\n' : ''));
  return { dir, L, V };
}

function run(cmd, { L, V }, ...rest) {
  return spawnSync(process.execPath, [ledger, cmd, ...rest, '--file', L, '--tiers', tiers, '--verdicts', V], {
    encoding: 'utf8',
  });
}

// Exact rows (class columns + 1h split). Hand-priced:
//   orch  opus-5-5   1000 in, 2000 out, 100000 read, 6000 w5m, 4000 w1h -> $0.126
//   doer  haiku-5-5  10000 in, 1000 out                                  -> 10000*0.1 + 1000*0.5 = $0.0015
//   gp    sonnet-5-5 10000 in, 1000 out                                  -> 10000*2 + 1000*10    = $0.03
//   run   haiku-5-5  20000 in                                            -> 20000*0.1            = $0.002
const cls = (input, output, cache_read = 0, cache_creation = 0, cache_creation_1h = 0) =>
  ({ input, output, cache_read, cache_creation, cache_creation_1h, tokens: input + output + cache_read + cache_creation });
const orch = { ts: '2026-12-01T00:00:01Z', source: 'hook', agent_type: 'warboss-orchestrator', agent_id: 'orchestrator-s', model: 'claude-opus-5-5', ...cls(1000, 2000, 100000, 10000, 4000) };
const doer = { ts: '2026-12-01T00:00:02Z', source: 'hook', agent_type: 'warboss-horde:doer', agent_id: 'agent-d1', model: 'claude-haiku-5-5', ...cls(10000, 1000) };
const gp = { ts: '2026-12-01T00:00:03Z', source: 'hook', agent_type: 'general-purpose', agent_id: 'agent-g1', model: 'claude-sonnet-5-5', ...cls(10000, 1000) };
const runner = { ts: '2026-12-01T00:00:04Z', source: 'hook', agent_type: 'warboss-horde:runner', agent_id: 'agent-r1', model: 'claude-haiku-5-5', ...cls(20000, 0) };

test('AC15 other subagents and the runner are not doers: own lines, out of tier split / LOW-share / verdicts', () => {
  const f = tmpFiles([orch, doer, gp, runner], [
    { agent_id: 'agent-d1', verdict: 'green' },
    { agent_id: 'agent-g1', verdict: 'green' },
  ]);
  const res = run('summary', f);
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout;
  assert.match(out, /LOW-share: 100% of doer dispatches/);
  assert.match(out, /other subagents: 1 dispatches, \$0\.0300 \(general-purpose\) — not counted as doers/);
  assert.match(out, /runner band \(verify\/ops execution\): 1 dispatches, \$0\.0020/);
  assert.match(out, /annotated: 1\/1   green: 1   red: 0/);
  // do band = doer + runner + other = 0.0015 + 0.002 + 0.03 = 0.0335; decide 0.126 -> 3.76 : 1
  assert.match(out, /do: doer \$0\.0015 \+ runner \$0\.0020 \+ other \$0\.0300 = \$0\.0335/);
  assert.match(out, /ratio decide:do = 3\.76 : 1/);
  // decide $ per green: 0.126 / 1 green
  assert.match(out, /decide \$ per green slice: \$0\.1260 \/ 1 greens = \$0\.1260/);
});

test('AC16 an unpriced row withholds the ratio; a legacy (no 1h split) row prints it as a range', () => {
  const unpricedOrch = { ...orch, model: 'claude-opus-5-9' };
  const a = run('summary', tmpFiles([unpricedOrch, doer]));
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /ratio decide:do withheld — 1 unpriced row\(s\) \(decide 1, do 0\)/);
  assert.doesNotMatch(a.stdout, /ratio decide:do = /);

  const { cache_creation_1h, ...legacyOrch } = orch; // 10000 writes: 0.114 at 5m .. 0.144 at 1h
  const b = run('summary', tmpFiles([legacyOrch, doer]));
  assert.equal(b.status, 0, b.stderr);
  // 0.114 / 0.0015 = 76.00 .. 0.144 / 0.0015 = 96.00
  assert.match(b.stdout, /ratio decide:do = 76\.00–96\.00 : 1/);
});

test('AC17 dollars lead: spend by tier with $%; tokens split fresh vs cache_read; tokens never called cost', () => {
  const res = run('summary', tmpFiles([orch, doer, gp, runner]));
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout;
  assert.match(out, /spend by tier/);
  assert.match(out, /\$%/);
  assert.match(out, /fresh/);
  assert.match(out, /cache_read/);
  // HIGH = orch 0.126 of total 0.1595 -> 79%
  assert.match(out, /HIGH share of spend: 79%/);
  assert.doesNotMatch(out, /real cost/i);
  assert.doesNotMatch(out, /quota vs plan limits/);
});

test('AC18 a stale stored est_usd does not change the printed total', () => {
  const res = run('summary', tmpFiles([{ ...doer, est_usd: 999 }]));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /TOTAL.*\$0\.0015/);
  assert.doesNotMatch(res.stdout, /999/);
});

test('AC19 summary and advise skip a malformed line, say so, and exit 0', () => {
  const f = tmpFiles([doer, '{oops', orch]);
  for (const cmd of ['summary', 'advise']) {
    const res = run(cmd, f);
    assert.equal(res.status, 0, `${cmd}: ${res.stderr}`);
    assert.match(res.stdout, /malformed lines skipped: 1/, cmd);
  }
});

test('AC20 annotate latest ignores other-subagent rows', () => {
  const f = tmpFiles([doer, gp]); // gp is newer, but is not a doer
  const res = run('annotate', f, 'latest', '{"verdict":"green"}');
  assert.equal(res.status, 0, res.stderr);
  const v = fs.readFileSync(f.V, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(v.at(-1).agent_id, 'agent-d1');
});

test('AC21 advise prices at read time and marks a tier with an unpriced row partial', () => {
  const a = run('advise', tmpFiles([{ ...doer, est_usd: 999 }]));
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /LOW\s.*\$0\.0015/);
  assert.doesNotMatch(a.stdout, /999/);

  const b = run('advise', tmpFiles([doer, { ...doer, agent_id: 'agent-d2', model: 'claude-haiku-5-9', tier: 'LOW' }]));
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /LOW\s.*\(partial\)/);
});

test('untiered models are named; no orchestrator / no greens omit the decide-per-green line', () => {
  const odd = { ...doer, agent_id: 'agent-x', model: 'some-other-model-v1', tier: undefined };
  const res = run('summary', tmpFiles([doer, odd]));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /⚠ untiered: some-other-model-v1 — not on the tiers\.json ladder; add each as a rung\./);
  assert.doesNotMatch(res.stdout, /decide \$ per green slice/);
  assert.match(res.stdout, /no orchestrator rows/);
});
