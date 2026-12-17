# Slice: hone-batch-real-tasks

Let `hone-batch.mjs` run tasks taken from real projects: an install step, the project's own test command, and hidden tests that live in several folders.

Fork tags: all `intent`. No open questions for you.

## File

EDIT ONLY `plugins/warboss-horde/scripts/hone-batch.mjs`. Everything a task without `task.json` does today must stay exactly the same. Update the header comment for the new flags and files.

## 1. Task layout

A task folder needs `repo/` and at least one of `hidden.test.mjs` or `hidden/`. Optional `task.json`:

```json
{ "setup": "<command>", "own_tests": "<command>", "hidden_tests": "<command>" }
```

All keys optional, unknown keys ignored. A `task.json` that exists but is not a JSON object, or has one of these keys with a value that is not a non-empty string → `die`. A task with `hidden/` needs `hidden_tests`, and `hidden_tests` needs `hidden/`; otherwise → `die`. `prepare` makes these checks before it creates anything.

Commands run through the shell (`spawnSync(cmd, { shell: true, cwd: <run dir>, ... })`) with timeout 300000 ms and `NODE_TEST_CONTEXT` deleted from the env. The existing node-test calls keep their own timeout.

## 2. prepare

- `--tasks <dir>` may be given more than once; the tasks of all folders are merged and sorted by name. The same task name in two folders → `die`. Default unchanged when the flag is absent.
- `--only <name>[,<name>...]` keeps only those tasks. A name that does not exist → `die`.
- Copying `repo/`: skip every `node_modules` folder at any depth, because its workspace links point back at the original.
- After copying, when the task has `setup`, run it in each run folder. Non-zero exit or timeout → `die` with the run id and the last 5 lines of its output.
- Each entry in `plan.json` `runs` gains `task_dir`: the absolute task folder, right after `task`.

## 3. score

- Task folder of a run: `<--tasks>/<task>` when `--tasks` is given (once or more; first folder that has the task wins), else the run's `task_dir` from the plan, else the default tasks folder.
- `own_tests_ok`: when the task has `own_tests`, exit code 0 of that command; else as today. Run it BEFORE the hidden files are put in place.
- `hidden`, when the task has `hidden_tests`:
  1. Copy every file under `<task>/hidden/` to the same relative path in the run folder. When a target already exists with different content → `die` (a hidden file must never replace the run's work). Same content is fine: it is left over from an interrupted score.
  2. Run the command.
  3. Always delete the files you copied, also after a timeout or an error. Leave folders.
  4. Count unindented output lines `/^ok \d+/` as pass and `/^not ok \d+/` as fail. `failing` = the text after `not ok N - `, with a trailing ` # time=…` removed. Strip ANSI colour codes first.
  5. `ok` = exit code 0 AND pass ≥ 1 AND fail 0. A command that ran no tests has proved nothing. Timeout: `failing: ['(timed out)']`. Non-zero exit with no failing line: `failing: ['(command failed)']`.

Put the hidden-file copy and cleanup in one function with `try/finally`.
