# Slice: hone-batch-root

EDIT ONLY `plugins/warboss-horde/scripts/hone-batch.mjs`. All forks `intent`.

`findRoot` takes the first transcript marked `HONE-RUN:<id>`. Two batches in one session use the same run ids, so it can
pick the wrong batch. Change it:

1. `findRoot(transcripts, id, out)`; `out` is the absolute batch folder. Put `out` on `ctx` in `score` and pass it in `buildRow`.
2. Candidates: transcripts whose first line has the marker, same regex as now.
3. In that first line, turn every run of backslashes (`/\\\\+/g`) that stands before a path character into one `/`, for the
   comparison only. Careful: the line is raw JSON, so the text after the marker is the two characters `\\n`; test the marker on
   the untouched line.
4. Drop a candidate when the normalized line contains `/prompts/<id>.md` but not `<out with forward slashes>/prompts/<id>.md`.
   Compare case-insensitively (Windows paths). A candidate with no `/prompts/<id>.md` at all stays.
5. Exactly one candidate left: return it. None or several: return null.

Update the comment above the function and remove the UNDECIDED note about several matches; that is now decided.
