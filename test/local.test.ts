/** local-models AC3–AC5 — see specs/local-models.spec.md */
import { test } from "node:test";
import assert from "node:assert/strict";
import { costOf } from "../src/cost.ts";
import { localClient, localModelSpec } from "../src/local.ts";

test("local-models AC3 localModelSpec prices every class at 0", () => {
  const spec = localModelSpec("qwen3-14b-32k");
  assert.deepEqual(spec, {
    id: "qwen3-14b-32k",
    label: "local:qwen3-14b-32k",
    inputPerMTok: 0,
    outputPerMTok: 0,
    cacheReadPerMTok: 0,
    cacheWritePerMTok: 0,
  });
  const cost = costOf(spec, {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadInputTokens: 1_000_000,
    cacheCreationInputTokens: 1_000_000,
  });
  assert.equal(cost, 0);
});

test("local-models AC4 localModelSpec rejects an empty id", () => {
  assert.throws(() => localModelSpec(""), /non-empty/);
  assert.throws(() => localModelSpec("   "), /non-empty/);
});

test("local-models AC5 localClient points at the given URL with no SDK retries", () => {
  const c = localClient("http://10.0.0.5:11434");
  assert.equal(c.baseURL, "http://10.0.0.5:11434");
  assert.equal(c.maxRetries, 0);
  assert.equal(c.timeout, 1_800_000);
});
