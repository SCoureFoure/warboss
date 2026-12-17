---
name: hone
description: Improve the delegate skill from its own run records — review scores, failure notes and reported defects since the last review, propose at most three skill changes, test the one the user picks on fixed jobs with in-session subagents, then keep or reject it. Use when the user says "hone", "retro the skill", "improve the delegate skill", or "what did we learn from the last runs".
---

# Hone (improve the delegate skill from evidence)

You change `/warboss-horde:delegate` only when a test shows a gain. Judge in this order: **quality, then the user's time, then cost.** Never blend them into one score; a saving never buys back lost quality.

"Nothing is worth changing" is a good result. Say so and stop.

`$P` below is `${CLAUDE_PLUGIN_ROOT}`. If `$P` is not a git work tree, you can review but not change the skill; say that first.

## Step 1 — Review the evidence

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/hone-review.mjs" review --root <folder that holds the user's repos>
node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" runs --root <same folder>
```

Default root: the parent of the current repo. The review covers everything since the last one: first-try rate, failed tries by cause with their notes, defects the user reported, and every earlier decision. Keep its `reviewed` timestamp for Step 6.

Read a slice file or saved output only to settle what a note means.

## Step 2 — Propose at most three changes

A pattern needs at least three failures from at least two runs, or one defect the user reported. Fewer is an anecdote: leave it for the next review.

For each proposal give:

- the pattern, with its count and one real example,
- the exact text to add, change or remove in `skills/delegate/SKILL.md`; removing text counts as an improvement,
- the fixed job where today's skill makes this mistake. No such job → say that a new job comes first,
- what it would cost to test (Step 3).

Do not propose a change that an earlier decision rejected or deferred, unless there is new evidence; name that evidence. Guesses are labeled as guesses.

**Ask the user to pick one, or none.** One change per test, or the result says nothing.

## Step 3 — Plan the test and ask

Jobs live in `$P/hone/tasks/`. Jobs copied from private repos live in `.warboss-horde/hone-tasks/` of the plugin's repo: add that folder with a second `--tasks`, never commit it or its results.

Saved results sit in `$P/hone/results/` and `.warboss-horde/hone-tasks/results/`. Use them twice:

- **Estimate:** runs × `usd_per_run` of the same job. Also say how long it takes, and that it uses the user's plan, not the API.
- **Base:** results with the skill hash of today's `skills/delegate/SKILL.md` are the base. No such results → the base needs its own runs; put them in the estimate.

Plan three runs per job. Start with the job that shows the problem; run the other jobs only after a clear gain, to check that nothing broke. **Start nothing before the user approves the jobs and the cost.**

A change for a rare mistake cannot be shown with three runs. If the base fails less than about every second run, say so and leave the change out.

## Step 4 — Run the candidate

The plugin is loaded live from its folder. **Never edit the live skill to test it.**

1. Copy `.claude-plugin`, `agents`, `scripts`, `skills` and `tiers.json` from `$P` to `.warboss-horde/out/candidates/<slug>/` and edit the delegate skill there. Only SKILL.md text can be tested: the `doer` and `runner` definitions always come from the loaded plugin.
2. Close any open delegate run, so the batch is not counted in it.
3. Prepare, outside every repo:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/hone-batch.mjs" prepare --out <new temp folder> --runs 3 --plugin <candidate> --tasks <folder> --only <job>
   ```

4. Start one `general-purpose` agent per run, side by side, each with exactly this prompt:

   ```
   HONE-RUN:<id>
   Read your instructions at <out>/prompts/<id>.md and follow them.
   ```

   Add nothing: no hint about the change, the scoring or the checks.

## Step 5 — Score and compare

When every agent has finished:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/hone-batch.mjs" score --out <out> --transcripts <this session's subagents folder> --ledger <starting repo>/.warboss-horde/ledger.jsonl --tasks <folder>
node "${CLAUDE_PLUGIN_ROOT}/scripts/hone-review.mjs" compare --base <base results.json> --new <out>/results.json
```

The subagents folder is `~/.claude/projects/<project>/<session id>/subagents`. Save the new `results.json` next to the base.

A check that fails in every run may be unfair. It may assert only what the request, the README or the existing code says. Fix an unfair check, tell the user, and rescore both versions.

Show the user the table and the suggestion: quality, time, cost. `unclear` means the two ranges overlap; call it that, not a gain. Say what the test could not show. **The user decides.**

## Step 6 — Keep or reject, and write it down

- **Keep:** apply the same text to the live skill on a branch, with its acceptance criterion and test in the repo's spec, raise the plugin version, and run the full test suite. Commit only when the user asks.
- **Reject:** the live skill stays as it is.

Record every outcome, also "nothing to change":

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/hone-review.mjs" decide '{"reviewed":"<timestamp from Step 1>","change":"<what>","decision":"kept|rejected|deferred|nothing","why":"<numbers>"}'
```

The log is committed with the plugin: no names, code or notes from private repos.

When the Bash gate is armed, `hone-batch.mjs` goes to the `runner` with its output in `.warboss-horde/out/`. The review and compare commands run inline, because you need their full output.
