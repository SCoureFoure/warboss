// Every assertion follows from TASK.md, README.md or the existing code of this task's repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (f) => import(pathToFileURL(path.resolve(process.env.TASK_DIR, f)).href);
const { handle } = await load('src/server.mjs');
const { emptyState } = await load('src/state.mjs');
const { encode, decode, replay } = await load('src/history.mjs');
const { describe } = await load('src/format.mjs');

const MIN = 60_000;

// Plays messages that must all be accepted; returns the final state, the events and the saved log.
function play(messages, from = { state: emptyState(), events: [] }) {
  let { state } = from;
  const events = [...from.events];
  for (const m of messages) {
    const res = handle(state, m);
    assert.equal(res.ok, true, `${JSON.stringify(m)} refused: ${res.error}`);
    events.push(res.event);
    state = res.state;
  }
  return { state, events };
}

const room = () => play([
  { type: 'join', from: 'ann', at: 0 },
  { type: 'join', from: 'bob', at: 1 },
  { type: 'join', from: 'cat', at: 2 },
]);
const kick = (extra = {}) => ({ type: 'kick', from: 'ann', target: 'bob', at: MIN, ...extra });

test('a moderator removes someone', () => {
  const { state } = play([kick()], room());
  assert.deepEqual(Object.keys(state.users), ['ann', 'cat']);
});

test('a member may not kick, and the refusal changes nothing', () => {
  const { state } = room();
  const before = structuredClone(state);
  assert.equal(handle(state, kick({ from: 'cat' })).ok, false);
  assert.deepEqual(state, before);
});

test('someone outside the room may not kick', () => {
  assert.equal(handle(room().state, kick({ from: 'zed' })).ok, false);
});

test('a target who is not in the room is refused', () => {
  assert.equal(handle(room().state, kick({ target: 'zed' })).ok, false);
});

test('a malformed kick is refused', () => {
  assert.equal(handle(room().state, kick({ target: undefined })).ok, false);
  assert.equal(handle(room().state, kick({ reason: 5 })).ok, false);
});

test('a kicked user is no longer shown as typing', () => {
  const { state } = play([{ type: 'typing', from: 'bob', at: 5 }, { type: 'typing', from: 'cat', at: 6 }, kick()], room());
  assert.deepEqual(state.typing, ['cat']);
});

test('a kicked user cannot join within 10 minutes and can afterwards', () => {
  const { state } = play([kick()], room());
  assert.equal(handle(state, { type: 'join', from: 'bob', at: MIN + 1 }).ok, false);
  assert.equal(handle(state, { type: 'join', from: 'bob', at: MIN + 10 * MIN - 1000 }).ok, false);
  const later = handle(state, { type: 'join', from: 'bob', at: MIN + 10 * MIN + 1000 });
  assert.equal(later.ok, true, later.error);
  assert.ok(later.state.users.bob);
});

test('a kick only keeps out the person who was kicked', () => {
  const { state } = play([kick()], room());
  assert.equal(handle(state, { type: 'join', from: 'dan', at: MIN + 1 }).ok, true);
});

test('leaving by choice does not keep anyone out', () => {
  const { state } = play([{ type: 'leave', from: 'bob', at: MIN }], room());
  assert.equal(handle(state, { type: 'join', from: 'bob', at: MIN + 1 }).ok, true);
});

test('a second kick starts a new 10 minutes', () => {
  const { state } = play([kick(), { type: 'join', from: 'bob', at: 12 * MIN }, kick({ at: 13 * MIN })], room());
  assert.equal(handle(state, { type: 'join', from: 'bob', at: 20 * MIN }).ok, false);
  assert.equal(handle(state, { type: 'join', from: 'bob', at: 24 * MIN }).ok, true);
});

for (const [label, extra] of [['with a reason', { reason: 'spam, "lots" of it' }], ['without a reason', {}]]) {
  test(`a kick ${label} survives the log`, () => {
    const { events } = play([kick(extra)], room());
    assert.deepEqual(decode(encode(events.at(-1))), events.at(-1));
  });
}

test('after a restart the state is the same and the kicked user is still kept out', () => {
  const { state, events } = play([{ type: 'typing', from: 'bob', at: 5 }, kick({ reason: 'spam' })], room());
  const restored = replay(events.map(encode));
  assert.deepEqual(restored, state);
  assert.equal(handle(restored, { type: 'join', from: 'bob', at: 2 * MIN }).ok, false);
  assert.equal(handle(restored, { type: 'join', from: 'bob', at: 12 * MIN }).ok, true);
});

test('after a restart the state is also the same once the user has come back', () => {
  const { state, events } = play([kick(), { type: 'join', from: 'bob', at: 12 * MIN }], room());
  assert.deepEqual(replay(events.map(encode)), state);
});

test('logs from before this change still replay', () => {
  const old = ['["join",0,"ann"]', '["join",1,"bob"]', '["say",2,"bob","hi",null]'];
  const state = replay(old);
  assert.deepEqual(Object.keys(state.users), ['ann', 'bob']);
  assert.equal(handle(state, kick()).ok, true);
});

test('the room shows who was kicked, by whom and why', () => {
  const { events } = play([kick({ reason: 'spam' })], room());
  const line = describe(events.at(-1));
  for (const part of ['ann', 'bob', 'spam']) assert.ok(line.includes(part), `"${line}" does not mention ${part}`);
  const plain = describe(play([kick()], room()).events.at(-1));
  assert.ok(plain.includes('bob'));
  assert.ok(!/undefined|null/.test(plain), plain);
});
