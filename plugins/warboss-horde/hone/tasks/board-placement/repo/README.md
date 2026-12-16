# board

Small helpers for a tile board.

- A tile is `{ x, y }`. Distance between tiles is always `distance(a, b)` from `src/board.mjs`.
- Boards are plain data and are never modified after they are created.
- An outcome a caller has to handle is returned, not thrown: `ok(value)` or `fail(reason)` from `src/result.mjs`. The
  reason is one of the codes listed there.
- A caller's mistake, such as a size that is not a whole number or is negative, throws a `TypeError`.
- Randomness is always passed in as `rng`, a function that returns a number from 0 up to but not including 1.
