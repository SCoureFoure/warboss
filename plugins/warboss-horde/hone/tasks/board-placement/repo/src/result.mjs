export const REASONS = {
  'out-of-bounds': 'the tile is off the board',
  blocked: 'the tile cannot hold anything',
  'no-room': 'not everything fits on the board',
};

export const ok = (value) => ({ ok: true, value });

export function fail(reason) {
  if (!Object.hasOwn(REASONS, reason)) throw new TypeError(`unknown reason: ${reason}`);
  return { ok: false, reason };
}
