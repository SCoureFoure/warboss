import { ok, fail } from './result.mjs';

const key = (x, y) => `${x},${y}`;

export function createBoard(width, height, blocked = []) {
  for (const n of [width, height]) {
    if (!Number.isInteger(n) || n < 1) throw new TypeError('width and height must be whole numbers above 0');
  }
  return { width, height, blocked: blocked.map((t) => key(t.x, t.y)) };
}

export const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function tileAt(board, x, y) {
  if (x < 0 || y < 0 || x >= board.width || y >= board.height) return fail('out-of-bounds');
  if (board.blocked.includes(key(x, y))) return fail('blocked');
  return ok({ x, y });
}

export function freeTiles(board) {
  const tiles = [];
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      const t = tileAt(board, x, y);
      if (t.ok) tiles.push(t.value);
    }
  }
  return tiles;
}
