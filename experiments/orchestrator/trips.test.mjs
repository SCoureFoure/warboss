// Offline tests for the orchestrator trip classifier. Pure: no filesystem. Run: node --test experiments/orchestrator/trips.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCalls, tripSummary } from './trips.mjs';

// One assistant record as a JSON line. `extra` is merged onto the top level of the record.
const rec = (id, blocks, extra = {}) => JSON.stringify({
  message: { id, role: 'assistant', model: 'claude-opus-x', usage: { input_tokens: 1 }, content: blocks },
  ...extra,
});
const tu = (name, input) => ({ type: 'tool_use', name, input });

test('a Read of a non-horde path is explore', () => {
  assert.deepEqual(classifyCalls(rec('m1', [tu('Read', { file_path: 'src/a.ts' })])), [{ id: 'm1', cls: 'explore' }]);
});

test('records sharing a message.id are one call, with tool_uses unioned', () => {
  const text = [
    rec('m1', [tu('Read', { file_path: 'src/a.ts' })]),
    rec('m1', [tu('Agent', { prompt: 'x' })]),
  ].join('\n');
  assert.deepEqual(classifyCalls(text), [{ id: 'm1', cls: 'dispatch' }]);
});

test('Write to slices is author, Write to src is build, backslash Edit to slices is author', () => {
  assert.deepEqual(classifyCalls(rec('a', [tu('Write', { file_path: '.warboss-horde/slices/x.md' })])), [{ id: 'a', cls: 'author' }]);
  assert.deepEqual(classifyCalls(rec('b', [tu('Write', { file_path: 'src/x.ts' })])), [{ id: 'b', cls: 'build' }]);
  assert.deepEqual(classifyCalls(rec('c', [tu('Edit', { file_path: 'C:\\r\\.warboss-horde\\slices\\x.md' })])), [{ id: 'c', cls: 'author' }]);
});

test('horde reads are horde, Grep without path is explore, Glob without trailing slash is explore', () => {
  assert.deepEqual(classifyCalls(rec('h', [tu('Read', { file_path: '.warboss-horde/out/r.txt' })])), [{ id: 'h', cls: 'horde' }]);
  assert.deepEqual(classifyCalls(rec('g', [tu('Grep', { pattern: 'x' })])), [{ id: 'g', cls: 'explore' }]);
  assert.deepEqual(classifyCalls(rec('l', [tu('Glob', { path: 'C:\\w\\.warboss-horde' })])), [{ id: 'l', cls: 'explore' }]);
});

test('text-only is text, Bash is ops, Skill is setup, unknown tool is other', () => {
  assert.deepEqual(classifyCalls(rec('t', [{ type: 'text', text: 'hi' }])), [{ id: 't', cls: 'text' }]);
  assert.deepEqual(classifyCalls(rec('o', [tu('Bash', { command: 'ls' })])), [{ id: 'o', cls: 'ops' }]);
  assert.deepEqual(classifyCalls(rec('s', [tu('Skill', { skill: 'x' })])), [{ id: 's', cls: 'setup' }]);
  assert.deepEqual(classifyCalls(rec('f', [tu('Foo', {})])), [{ id: 'f', cls: 'other' }]);
});

test('a call holding a Read of src and a Write to slices is author (F1 priority)', () => {
  const text = rec('p', [tu('Read', { file_path: 'src/a.ts' }), tu('Write', { file_path: '.warboss-horde/slices/s.md' })]);
  assert.deepEqual(classifyCalls(text), [{ id: 'p', cls: 'author' }]);
});

test('synthetic, usage-less, unparseable and user records produce no calls', () => {
  const read = tu('Read', { file_path: 'src/a.ts' });
  const synthetic = JSON.stringify({ message: { id: 'syn', role: 'assistant', model: '<synthetic>', usage: { input_tokens: 1 }, content: [read] } });
  const noUsage = JSON.stringify({ message: { id: 'nu', role: 'assistant', model: 'claude-opus-x', content: [read] } });
  const user = '{"message":{"role":"user","content":"x"}}';
  const text = [synthetic, noUsage, 'not json', user, rec('ok', [read])].join('\n');
  assert.equal(classifyCalls(text).length, 1);
  assert.deepEqual(classifyCalls(text), [{ id: 'ok', cls: 'explore' }]);
});

test('tripSummary counts calls, classes, and trips around the first author', () => {
  assert.deepEqual(
    tripSummary(['setup', 'explore', 'explore', 'author', 'explore', 'dispatch']),
    { calls: 6, byCls: { setup: 1, explore: 3, author: 1, dispatch: 1 }, firstAuthor: 3, preTrips: 2, lateTrips: 1 },
  );
});

test('tripSummary with no author counts every explore as pre-trip', () => {
  assert.deepEqual(
    tripSummary(['explore', 'explore', 'dispatch']),
    { calls: 3, byCls: { explore: 2, dispatch: 1 }, firstAuthor: null, preTrips: 2, lateTrips: 0 },
  );
});

test('tripSummary of no calls is all zeros', () => {
  assert.deepEqual(tripSummary([]), { calls: 0, byCls: {}, firstAuthor: null, preTrips: 0, lateTrips: 0 });
});
