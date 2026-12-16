Add `placeTowns(board, count, minGap, rng)` in `src/place.mjs`.

It picks `count` free tiles at random so that every two towns are at least `minGap` apart, and gives back the tiles.
The same `rng` sequence must give the same towns. If they can't all fit, report that the way the rest of the code does.
Add tests.
