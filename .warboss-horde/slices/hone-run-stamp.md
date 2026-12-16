# Slice: hone-run-stamp — `versionStamp(pluginRoot)`

Fork tags: none open. All behavior below is decided (spec D2, D3 in `specs/hone-loop.spec.md`).

## Create exactly one file

`plugins/warboss-horde/scripts/run-stamp.mjs` (new, ESM, Node ≥ 22, no dependencies beyond `node:` built-ins).
Touch no other file.

## Export

```js
export function versionStamp(pluginRoot) // -> { plugin_version: string|null, skill_hash: string|null }
```

- `plugin_version`: read `<pluginRoot>/.claude-plugin/plugin.json`, parse JSON, return its `version` field when it is
  a non-empty string. Any failure (file missing, bad JSON, field missing or not a non-empty string) → `null`.
- `skill_hash`: read `<pluginRoot>/skills/delegate/SKILL.md` as UTF-8, replace every `\r\n` with `\n`, SHA-256 the
  result (`node:crypto`, input encoding `utf8`), take the hex digest, return the **first 12 characters**.
  Read failure → `null`.
- Never throws. Each field fails independently (a missing SKILL.md does not null `plugin_version`).

## Also export

```js
export const DEFAULT_PLUGIN_ROOT // absolute path of the directory one level above this script's directory
```

(i.e. `path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')`).

## Acceptance

| Input | Expected |
| --- | --- |
| root with SKILL.md `"a\nb\n"`, plugin.json `{"version":"9.9.9"}` | `plugin_version:"9.9.9"`, `skill_hash` matches `/^[0-9a-f]{12}$/` |
| same, SKILL.md `"a\r\nb\r\n"` | same `skill_hash` as the LF case |
| same, SKILL.md `"a\nc\n"` | different `skill_hash` |
| root without `skills/delegate/SKILL.md` | `skill_hash:null`, `plugin_version` still `"9.9.9"` |
| root without `.claude-plugin/plugin.json` | `plugin_version:null`, `skill_hash` still a hash |
| plugin.json `{"version":""}` or `{}` | `plugin_version:null` |

Header comment: 3–6 lines saying what the stamp is for (hone-loop phase 1: every run records which skill version
ran) and pointing at `specs/hone-loop.spec.md`.
