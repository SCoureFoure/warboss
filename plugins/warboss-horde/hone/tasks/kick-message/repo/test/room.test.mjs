import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELDS } from '../src/messages.mjs';
import { handle } from '../src/server.mjs';
import { emptyState } from '../src/state.mjs';
import { encode, replay } from '../src/history.mjs';
import { describe } from '../src/format.mjs';

function play(messages) {
  let state = emptyState();
  const events = [];
  messages.forEach((m, i) => {
    const res = handle(state, { at: i, ...m });
    assert.equal(res.ok, true, res.error);
    events.push(res.event);
    state = res.state;
  });
  return { state, events };
}

const BASIC = [
  { type: 'join', from: 'ann' },
  { type: 'join', from: 'bob' },
  { type: 'typing', from: 'bob' },
  { type: 'say', from: 'bob', text: 'hi', replyTo: 'ann' },
  { type: 'promote', from: 'ann', target: 'bob' },
];

test('the known message types', () => {
  assert.deepEqual(Object.keys(FIELDS), ['join', 'leave', 'say', 'typing', 'promote']);
});

test('the first person in is moderator and can promote', () => {
  const { state } = play(BASIC);
  assert.deepEqual(state.users, { ann: { role: 'moderator' }, bob: { role: 'moderator' } });
});

test('members cannot promote, and nobody can promote someone who is not here', () => {
  const { state } = play(BASIC.slice(0, 2));
  assert.equal(handle(state, { type: 'promote', from: 'bob', target: 'ann', at: 9 }).ok, false);
  assert.equal(handle(state, { type: 'promote', from: 'ann', target: 'zed', at: 9 }).ok, false);
});

test('replay gives the same state', () => {
  const { state, events } = play(BASIC);
  assert.deepEqual(replay(events.map(encode)), state);
});

test('events read as text', () => {
  const { events } = play(BASIC);
  assert.equal(describe(events[3]), 'bob (to ann): hi');
});
