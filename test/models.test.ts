/** cost-ledger AC24–AC25 — see specs/cost-ledger.spec.md */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TIERS } from "../src/models.ts";

const tiersJson = JSON.parse(readFileSync("plugins/warboss-horde/tiers.json", "utf8")) as {
  pricing: Record<string, { input: number; output: number; cache_read: number; cache_write: number }>;
};

test("AC24 every harness TIERS rate equals the plugin price table for the same model", () => {
  for (const [tier, spec] of Object.entries(TIERS)) {
    // Pricing keys are the model id without the `claude-` prefix, which is each spec's label.
    const p = tiersJson.pricing[spec.label];
    assert.ok(p, `${tier}: no tiers.json pricing entry for ${spec.label}`);
    assert.deepEqual(
      [spec.inputPerMTok, spec.outputPerMTok, spec.cacheReadPerMTok, spec.cacheWritePerMTok],
      [p.input, p.output, p.cache_read, p.cache_write],
      `${tier} (${spec.id}) disagrees with tiers.json`,
    );
  }
});

test("AC25 project settings run no second meter (record-cost hook retired)", () => {
  const settings = readFileSync(".claude/settings.json", "utf8");
  assert.ok(!settings.includes("record-cost"), ".claude/settings.json still wires src/hooks/record-cost.ts");
});
