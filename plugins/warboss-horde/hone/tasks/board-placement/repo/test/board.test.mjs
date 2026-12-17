import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoard, distance, freeTiles, tileAt } from '../src/board.mjs';

test('tileAt reports the edge and blocked tiles', () => {
  const b = createBoard(2, 2, [{ x: 1, y: 1 }]);
  assert.deepEqual(tileAt(b, 0, 0), { ok: true, value: { x: 0, y: 0 } });
  assert.deepEqual(tileAt(b, 2, 0), { ok: false, reason: 'out-of-bounds' });
  assert.deepEqual(tileAt(b, 1, 1), { ok: false, reason: 'blocked' });
});

test('freeTiles skips blocked tiles', () => {
  assert.equal(freeTiles(createBoard(3, 3, [{ x: 1, y: 1 }])).length, 8);
});

test('distance counts steps', () => {
  assert.equal(distance({ x: 0, y: 0 }, { x: 2, y: 3 }), 5);
});

test('createBoard refuses a bad size', () => {
  assert.throws(() => createBoard(0, 3), TypeError);
  assert.throws(() => createBoard(1.5, 3), TypeError);
});
