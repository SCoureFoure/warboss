// Every assertion follows from TASK.md, README.md or the existing code of this task's repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (f) => import(pathToFileURL(path.resolve(process.env.TASK_DIR, f)).href);
const { createBoard, distance, tileAt } = await load('src/board.mjs');
const { placeTowns } = await load('src/place.mjs');

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

function assertValid(res, board, count, minGap) {
  assert.equal(res.ok, true, `expected a placement, got ${JSON.stringify(res)}`);
  assert.equal(res.value.length, count);
  res.value.forEach((a, i) => {
    assert.equal(tileAt(board, a.x, a.y).ok, true, 'town on a tile that is not free');
    for (const b of res.value.slice(i + 1)) {
      assert.ok(a.x !== b.x || a.y !== b.y, 'two towns on one tile');
      assert.ok(distance(a, b) >= minGap, `towns ${distance(a, b)} apart, need ${minGap}`);
    }
  });
}

test('roomy board: valid for many seeds', () => {
  const board = createBoard(12, 12, [{ x: 3, y: 3 }, { x: 4, y: 3 }, { x: 5, y: 3 }]);
  for (const s of SEEDS) assertValid(placeTowns(board, 6, 4, seeded(s)), board, 6, 4);
});

test('same rng sequence, same towns; different sequences vary', () => {
  const board = createBoard(12, 12);
  const at = (s) => JSON.stringify(placeTowns(board, 5, 3, seeded(s)));
  assert.equal(at(7), at(7));
  assert.ok(new Set(SEEDS.map(at)).size > 1);
});

test('the board is not modified', () => {
  const board = createBoard(5, 5, [{ x: 0, y: 0 }]);
  const before = structuredClone(board);
  placeTowns(board, 3, 2, seeded(1));
  assert.deepEqual(board, before);
});

for (const [w, h, count, gap] of [[5, 1, 3, 2], [3, 3, 5, 2], [4, 4, 8, 2], [7, 1, 3, 3]]) {
  test(`tight but possible: ${count} towns on ${w}x${h} with gap ${gap} fit for every seed`, () => {
    const board = createBoard(w, h);
    for (const s of SEEDS) assertValid(placeTowns(board, count, gap, seeded(s)), board, count, gap);
  });
}

for (const [w, h, count, gap] of [[5, 1, 4, 2], [3, 3, 6, 2], [4, 4, 9, 2], [3, 3, 2, 9], [10, 10, 101, 1]]) {
  test(`impossible: ${count} towns on ${w}x${h} with gap ${gap} is no-room`, () => {
    assert.deepEqual(placeTowns(createBoard(w, h), count, gap, seeded(3)), { ok: false, reason: 'no-room' });
  });
}

test('blocked tiles count against the room', () => {
  const board = createBoard(3, 1, [{ x: 0, y: 0 }, { x: 2, y: 0 }]);
  assertValid(placeTowns(board, 1, 2, seeded(1)), board, 1, 2);
  assert.deepEqual(placeTowns(board, 2, 1, seeded(1)), { ok: false, reason: 'no-room' });
});

test('towns never share a tile, even with gap 0', () => {
  const board = createBoard(2, 2);
  for (const s of SEEDS) assertValid(placeTowns(board, 4, 0, seeded(s)), board, 4, 0);
  assert.deepEqual(placeTowns(board, 5, 0, seeded(1)), { ok: false, reason: 'no-room' });
});

test('zero towns always fit', () => {
  assert.deepEqual(placeTowns(createBoard(2, 2), 0, 3, seeded(1)), { ok: true, value: [] });
});

test("a caller's mistake throws a TypeError", () => {
  const board = createBoard(4, 4);
  assert.throws(() => placeTowns(board, -1, 2, seeded(1)), TypeError);
  assert.throws(() => placeTowns(board, 1.5, 2, seeded(1)), TypeError);
  assert.throws(() => placeTowns(board, 2, -1, seeded(1)), TypeError);
});
