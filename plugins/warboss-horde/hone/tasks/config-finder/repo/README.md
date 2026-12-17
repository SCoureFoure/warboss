# tool

Lists the source files named in a project's `.tool.json`:

```json
{ "entries": ["src/main.js", "../shared/util.js"] }
```

- Entries are relative to the folder that holds `.tool.json`.
- Every path this code returns is absolute. Paths passed in may be relative to the current folder.
- The repo root is the nearest folder with a `.git` in it. We use git worktrees and submodules a lot, where `.git` is a
  file instead of a folder.
- Outside a git repo the tool only looks in the folder it was started from. A stray config in someone's home folder
  must never be picked up.
