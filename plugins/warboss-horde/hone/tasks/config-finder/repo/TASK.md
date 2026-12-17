`loadConfig` only works when you run the tool from the folder that holds `.tool.json`. Make it work from subfolders too.

Add `findConfig(startDir)` in `src/find-config.mjs`: it returns the path of the nearest `.tool.json` in `startDir` or a
folder above it, or `null` when there is none. Don't look above the repo root. Use it in `loadConfig`. Add tests.
