// Acceptance guard for the shared cost core (specs/cost-ledger.spec.md AC1-AC11).
// Every dollar figure below is hand-computed from the official price sheet
// (platform.claude.com/docs/en/about-claude/pricing, fetched 2026-12-03), NOT
// echoed from the implementation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  rowUsd, roleOf, tierForModel, tierOf, parseLedgerText, sumUsd, fmtUsd, sumTranscript, blendedUsdPerM,
} from '../scripts/cost-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tiers = JSON.parse(fs.readFileSync(path.resolve(here, '..', 'tiers.json'), 'utf8'));
const close = (a, b) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// Opus 5.5: input 4, output 20, cache read 0.20, 5m write 5, 1h write 8 ($/MTok).
const opus55 = {
  model: 'claude-opus-5-5', input: 1000, output: 2000, cache_read: 100000,
  cache_creation: 10000, cache_creation_1h: 4000,
};

test('AC1 exact row: priced from class columns at read time; stored est_usd ignored', () => {
  const r = rowUsd({ ...opus55, est_usd: 999 }, tiers);
  // 1000*4 + 2000*20 + 100000*0.2 + 6000*5 + 4000*8 = 126000 -> $0.126
  close(r.low, 0.126);
  close(r.high, 0.126);
  assert.equal(r.kind, 'exact');
});

test('AC2 legacy row without cache_creation_1h: 5m..1h range, kind approx', () => {
  const { cache_creation_1h, ...legacy } = opus55;
  const r = rowUsd(legacy, tiers);
  close(r.low, 0.114);  // writes 10000*5  = 50000 + 64000
  close(r.high, 0.144); // writes 10000*8  = 80000 + 64000
  assert.equal(r.kind, 'approx');
});

test('AC2b legacy row with zero writes is exact (nothing to be unsure about)', () => {
  const r = rowUsd({ model: 'claude-opus-5-5', input: 1000, output: 0, cache_read: 0, cache_creation: 0 }, tiers);
  close(r.low, 0.004);
  close(r.high, 0.004);
  assert.equal(r.kind, 'exact');
});

test('AC3 buckets.above on Haiku 5.5 priced at the >100k rates, base at base rates', () => {
  const r = rowUsd({
    model: 'claude-haiku-5-5', input: 60000, output: 2000, cache_read: 150000,
    cache_creation: 20000, cache_creation_1h: 0,
    buckets: { above: { input: 10000, output: 1000, cache_read: 150000, cache_creation: 20000, cache_creation_1h: 0 } },
  }, tiers);
  // base: 50000*0.1 + 1000*0.5 = 5500
  // above: 10000*0.5 + 1000*2.5 + 150000*0.05 + 20000*0.625 = 27500
  close(r.low, 0.033);
  assert.equal(r.kind, 'exact');
});

test('AC4 buckets.fast doubles every class on Opus 5.5; unpriced on a model without fast_multiplier', () => {
  const r = rowUsd({
    model: 'claude-opus-5-5', input: 2000, output: 1000, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
    buckets: { fast: { input: 1000, output: 1000, cache_read: 0, cache_creation: 0, cache_creation_1h: 0 } },
  }, tiers);
  // base 1000*4 = 4000; fast 1000*8 + 1000*40 = 48000
  close(r.low, 0.052);
  const s = rowUsd({
    model: 'claude-sonnet-5-5', input: 1000, output: 0, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
    buckets: { fast: { input: 1000, output: 0, cache_read: 0, cache_creation: 0, cache_creation_1h: 0 } },
  }, tiers);
  assert.equal(s.kind, 'unpriced');
  assert.equal(s.low, null);
  assert.equal(s.high, null);
});

test('AC5 web search requests are $10 per 1000', () => {
  const r = rowUsd({
    model: 'claude-opus-5-5', input: 0, output: 0, cache_read: 0, cache_creation: 0, cache_creation_1h: 0,
    web_search_requests: 3,
  }, tiers);
  close(r.low, 0.03);
});

test('AC6 no class columns: stored est_usd is blended; neither is unpriced', () => {
  const b = rowUsd({ model: 'haiku', tokens: 7172, est_usd: 0.5 }, tiers);
  assert.equal(b.kind, 'blended');
  close(b.low, 0.5);
  close(b.high, 0.5);
  const u = rowUsd({ model: 'haiku', tokens: 7172 }, tiers);
  assert.equal(u.kind, 'unpriced');
  assert.equal(u.low, null);
});

test('AC7 model with no price entry is unpriced even with class columns', () => {
  const r = rowUsd({ ...opus55, model: 'claude-opus-5-9' }, tiers);
  assert.equal(r.kind, 'unpriced');
});

test('AC8 roleOf covers orchestrator / doer / runner / other / missing agent_type', () => {
  assert.equal(roleOf({ agent_type: 'warboss-orchestrator' }), 'orchestrator');
  assert.equal(roleOf({ agent_type: 'warboss-horde:doer' }), 'doer');
  assert.equal(roleOf({ agent_type: 'doer' }), 'doer');
  assert.equal(roleOf({ agent_type: 'warboss-horde:runner' }), 'runner');
  assert.equal(roleOf({ agent_type: 'runner' }), 'runner');
  assert.equal(roleOf({ agent_type: 'general-purpose' }), 'other');
  assert.equal(roleOf({ agent_type: 'web-fetch' }), 'other');
  assert.equal(roleOf({ agent_type: 'Explore' }), 'other');
  assert.equal(roleOf({ agent_type: 'doer-helper' }), 'other'); // must END in doer
  assert.equal(roleOf({ model: 'haiku', tokens: 1 }), 'doer');  // manual add / legacy
});

test('AC8b tierOf: stamped tier wins, then ladder match, then untiered', () => {
  const ladder = tiers.ladder;
  assert.equal(tierForModel(ladder, 'claude-haiku-5-5'), 'LOW');
  assert.equal(tierForModel(ladder, 'claude-fable-5-2'), 'HIGH');
  assert.equal(tierOf({ tier: 'MID', model: 'claude-haiku-5-5' }, ladder), 'MID');
  assert.equal(tierOf({ model: 'claude-sonnet-5-5' }, ladder), 'MID');
  assert.equal(tierOf({ model: 'some-other-model-v1' }, ladder), 'untiered');
});

test('AC9 parseLedgerText: last row per (agent_id, model), manual rows never merge, synthetic dropped, malformed counted', () => {
  const text = [
    JSON.stringify({ agent_id: 'a', model: 'm', tokens: 1 }),
    JSON.stringify({ agent_id: 'a', model: 'm', tokens: 5 }),
    JSON.stringify({ agent_id: 'a', model: 'm2', tokens: 7 }),
    JSON.stringify({ model: 'haiku', tokens: 3 }),
    JSON.stringify({ model: 'haiku', tokens: 3 }),
    JSON.stringify({ agent_id: 's', model: '<synthetic>', tokens: 0 }),
    '{not json',
    '',
  ].join('\n');
  const { rows, malformed } = parseLedgerText(text);
  assert.equal(malformed, 1);
  assert.equal(rows.length, 4);
  assert.equal(rows.find((r) => r.agent_id === 'a' && r.model === 'm').tokens, 5);
  assert.ok(!rows.some((r) => r.model === '<synthetic>'));
});

test('AC10 sumUsd counts kinds; fmtUsd renders exact, range, partial', () => {
  const { cache_creation_1h, ...legacy } = opus55;
  const s = sumUsd([
    opus55,                                   // exact 0.126
    legacy,                                   // approx 0.114..0.144
    { model: 'haiku', tokens: 1, est_usd: 0.01 }, // blended 0.01
    { model: 'claude-nope-1', input: 1, output: 0, cache_read: 0, cache_creation: 0 }, // unpriced
  ], tiers);
  close(s.low, 0.25);
  close(s.high, 0.28);
  assert.equal(s.n, 4);
  assert.equal(s.unpriced, 1);
  assert.equal(s.approx, 1);
  assert.equal(s.blended, 1);

  assert.equal(fmtUsd(sumUsd([opus55], tiers)), '$0.1260');
  assert.equal(fmtUsd(sumUsd([legacy], tiers)), '$0.1140–$0.1440');
  assert.match(fmtUsd(s), /^\$0\.2500–\$0\.2800 \(partial: 1 unpriced\)$/);
});

const line = (id, model, usage) => JSON.stringify({ message: { id, role: 'assistant', model, usage } });

test('AC11 sumTranscript: dedupe by id, synthetic skipped, above/fast buckets, web search, usd agrees with rowUsd', () => {
  const text = [
    line('h1', 'claude-haiku-5-5', { input_tokens: 1, output_tokens: 1 }), // superseded by the next line
    line('h1', 'claude-haiku-5-5', { input_tokens: 50000, output_tokens: 1000 }),
    line('h2', 'claude-haiku-5-5', {
      input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 100000, cache_creation_input_tokens: 50000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 50000 },
    }),
    line('s1', '<synthetic>', { input_tokens: 0, output_tokens: 0 }),
    line('o1', 'claude-opus-5-5', { input_tokens: 1000, output_tokens: 1000, speed: 'fast' }),
    line('o2', 'claude-opus-5-5', {
      input_tokens: 1000, output_tokens: 0, speed: 'standard', server_tool_use: { web_search_requests: 2 },
    }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
    'garbage',
  ].join('\n');
  const byModel = sumTranscript(text, tiers);
  assert.deepEqual([...byModel.keys()].sort(), ['claude-haiku-5-5', 'claude-opus-5-5']);

  const h = byModel.get('claude-haiku-5-5');
  assert.equal(h.input, 50000);
  assert.equal(h.output, 2000);
  assert.equal(h.cache_read, 100000);
  assert.equal(h.cache_creation, 50000);
  assert.equal(h.cache_creation_1h, 50000);
  assert.deepEqual(h.buckets, {
    above: { input: 0, output: 1000, cache_read: 100000, cache_creation: 50000, cache_creation_1h: 50000 },
  });
  // base 50000*0.1 + 1000*0.5 = 5500; above 1000*2.5 + 100000*0.05 + 50000*1 = 57500
  close(h.usd, 0.063);
  close(rowUsd({ model: 'claude-haiku-5-5', ...h }, tiers).low, h.usd);

  const o = byModel.get('claude-opus-5-5');
  assert.equal(o.input, 2000);
  assert.equal(o.web_search_requests, 2);
  assert.deepEqual(o.buckets, {
    fast: { input: 1000, output: 1000, cache_read: 0, cache_creation: 0, cache_creation_1h: 0 },
  });
  // fast 1000*8 + 1000*40 = 48000; base 1000*4 = 4000; search 2*0.01
  close(o.usd, 0.072);
  close(rowUsd({ model: 'claude-opus-5-5', ...o }, tiers).low, o.usd);
});

test('AC13 blendedUsdPerM derives from blend.mix x the alias model rates; full ids work; unknown is null', () => {
  // mix: input .004, output .018, cache_read .86, cache_write(5m) .118
  close(blendedUsdPerM(tiers, 'haiku'), 0.004 * 0.1 + 0.018 * 0.5 + 0.86 * 0.01 + 0.118 * 0.125); // 0.03275
  close(blendedUsdPerM(tiers, 'sonnet'), 0.004 * 2 + 0.018 * 10 + 0.86 * 0.1 + 0.118 * 2.5);    // 0.569
  close(blendedUsdPerM(tiers, 'opus'), 0.004 * 4 + 0.018 * 20 + 0.86 * 0.2 + 0.118 * 5);        // 1.138
  close(blendedUsdPerM(tiers, 'claude-haiku-5-5'), 0.03275);
  assert.equal(blendedUsdPerM(tiers, 'claude-nope-1'), null);
  assert.equal(blendedUsdPerM({ pricing: tiers.pricing }, 'haiku'), null); // no blend config -> null
});

test('AC11b sumTranscript: one unpriced message makes the model usd null; no buckets key when empty', () => {
  const byModel = sumTranscript([
    line('x1', 'claude-nope-1', { input_tokens: 10, output_tokens: 1 }),
    line('y1', 'claude-sonnet-5-5', { input_tokens: 10, output_tokens: 1 }),
  ].join('\n'), tiers);
  assert.equal(byModel.get('claude-nope-1').usd, null);
  assert.equal(byModel.get('claude-sonnet-5-5').buckets, undefined);
});
