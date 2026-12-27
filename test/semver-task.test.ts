/**
 * Fixture check for tasks/semver-compare: the task loads, a reference
 * implementation scores 1.0 on the grader and the hidden battery (so the
 * battery's expected values are right), a plausible wrong implementation
 * passes the grader but fails the hidden cases it was built to catch, and the
 * arm-B prompt does not leak any hidden input.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTask, auditNoContamination } from "../src/experiment/task.ts";
import { buildPrompt } from "../src/experiment/arms.ts";
import { judge } from "../src/runner.ts";
import type { ContractCase } from "../src/contract.ts";

const _thisDir = dirname(fileURLToPath(import.meta.url));
const SEMVER_DIR = join(_thisDir, "..", "tasks", "semver-compare");

const REFERENCE = String.raw`
function compareSemver(a, b) {
  const ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
  const RE = new RegExp(
    "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)" +
    "(?:-(" + ID + "(?:\\." + ID + ")*))?" +
    "(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$"
  );
  function parse(v) {
    if (typeof v !== "string") throw new Error("not a string");
    const m = RE.exec(v);
    if (!m) throw new Error("invalid version: " + v);
    return {
      nums: [Number(m[1]), Number(m[2]), Number(m[3])],
      pre: m[4] === undefined ? [] : m[4].split("."),
    };
  }
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    if (x.pre.length === y.pre.length) return 0;
    return x.pre.length === 0 ? 1 : -1;
  }
  const isNum = (s) => /^\d+$/.test(s);
  const n = Math.min(x.pre.length, y.pre.length);
  for (let i = 0; i < n; i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === q) continue;
    const pn = isNum(p);
    const qn = isNum(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  if (x.pre.length === y.pre.length) return 0;
  return x.pre.length < y.pre.length ? -1 : 1;
}
`;

// Same as REFERENCE except two classic misreadings: identifiers count as
// numeric when parseInt succeeds, and non-numeric identifiers compare with
// localeCompare instead of by ASCII code.
const WRONG = REFERENCE.replace(
  "const isNum = (s) => /^\\d+$/.test(s);",
  "const isNum = (s) => !Number.isNaN(parseInt(s, 10));",
)
  .replace("if (pn && qn) return Number(p) < Number(q) ? -1 : 1;", "if (pn && qn) return parseInt(p, 10) < parseInt(q, 10) ? -1 : 1;")
  .replace("return p < q ? -1 : 1;", "return p.localeCompare(q) < 0 ? -1 : 1;");

test("semver-compare: task loads with the expected entry and case counts", () => {
  const task = loadTask(SEMVER_DIR);
  assert.equal(task.grader.entry, "compareSemver");
  assert.equal(task.grader.examples.length, 10);
  assert.equal(task.hidden.length, 22);
});

test("semver-compare: reference implementation scores 1.0 on grader and hidden battery", () => {
  const task = loadTask(SEMVER_DIR);
  const onGrader = judge(task.grader, REFERENCE);
  assert.equal(onGrader.score, 1, onGrader.feedback);
  const onHidden = judge(task.grader, REFERENCE, {
    battery: task.hidden as unknown as ContractCase[],
    expectedHash: task.grader.hash,
  });
  const failed = onHidden.results
    .map((r, i) => (r.pass ? null : task.hidden[i]!.name))
    .filter((x) => x !== null);
  assert.deepEqual(failed, []);
});

test("semver-compare: wrong reading passes the grader but fails the cases built to catch it", () => {
  const task = loadTask(SEMVER_DIR);
  assert.notEqual(WRONG, REFERENCE, "WRONG must differ from REFERENCE");
  const onGrader = judge(task.grader, WRONG);
  assert.equal(onGrader.score, 1, onGrader.feedback);
  const onHidden = judge(task.grader, WRONG, {
    battery: task.hidden as unknown as ContractCase[],
    expectedHash: task.grader.hash,
  });
  const failed = onHidden.results
    .map((r, i) => (r.pass ? null : task.hidden[i]!.name))
    .filter((x) => x !== null);
  assert.ok(failed.includes("ascii-uppercase-first"), `failed: ${failed.join(", ")}`);
  assert.ok(failed.includes("digit-led-alnum"), `failed: ${failed.join(", ")}`);
});

test("semver-compare: arm-B prompt does not contain any hidden input", () => {
  const task = loadTask(SEMVER_DIR);
  assert.doesNotThrow(() => auditNoContamination([buildPrompt("B", task)], task.hidden));
});
