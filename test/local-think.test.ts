import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../src/agent.ts";
import { analyzeLocalThinkArm, runLocalThink, type ThinkArm } from "../src/experiment/local-think.ts";

const GOOD = '```js\nfunction greet(name) { return "hi " + name; }\n```';
const BAD = '```js\nfunction greet(name) { return "nope"; }\n```';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "lt-"));
}

function makeTasksDir(): string {
  const tasksDir = tempDir();
  const dir = join(tasksDir, "greet");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "requirement.md"),
    'Write a function greet(name) that returns "hi " followed by name.',
  );
  writeFileSync(
    join(dir, "task.json"),
    JSON.stringify({
      name: "greet",
      entry: "greet",
      version: "1",
      examples: [{ name: "ann", input: ["ann"], expected: "hi ann" }],
      armCSubset: ["ann"],
    }),
  );
  writeFileSync(
    join(dir, "hidden-battery.json"),
    JSON.stringify([
      { name: "zed", input: ["zed-hidden-zz"], expected: "hi zed-hidden-zz", coveredBy: ["ann"] },
    ]),
  );
  return tasksDir;
}

function fake(code: string): MessagesClient & { bodies: Anthropic.MessageCreateParamsNonStreaming[] } {
  const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    bodies,
    messages: {
      async create(body) {
        bodies.push(body);
        return {
          id: "m",
          type: "message",
          role: "assistant",
          model: body.model,
          stop_reason: "end_turn",
          stop_sequence: null,
          content: [{ type: "text", text: code }],
          usage: { input_tokens: 10, output_tokens: 20 },
        } as unknown as Anthropic.Message;
      },
    },
  };
}

test("local-models AC6 analyzeLocalThinkArm computes seconds per green", () => {
  const result = analyzeLocalThinkArm("think", [
    { green: true, attempts: 1, finalScore: 1, wallMs: 10000, outputTokens: 100 },
    { green: false, attempts: 5, finalScore: 0.5, wallMs: 30000, outputTokens: 300 },
  ]);
  assert.deepEqual(result, {
    arm: "think",
    n: 2,
    greenRate: 0.5,
    meanFinalHiddenScore: 0.75,
    meanAttempts: 3,
    meanWallSec: 20,
    secPerGreen: 40,
    meanOutputTokens: 200,
  });
});

test("local-models AC7 no greens gives Infinity secPerGreen; no sessions gives zeros", () => {
  const red = analyzeLocalThinkArm("think", [
    { green: false, attempts: 5, finalScore: 0, wallMs: 30000, outputTokens: 300 },
  ]);
  assert.equal(red.secPerGreen, Infinity);

  const empty = analyzeLocalThinkArm("think", []);
  assert.equal(empty.n, 0);
  assert.equal(empty.greenRate, 0);
  assert.equal(empty.meanWallSec, 0);
  assert.equal(empty.secPerGreen, Infinity);
});

test("local-models AC8 sessions interleave arms and carry model and max_tokens", async () => {
  const client = fake(GOOD);
  await runLocalThink({
    n: 2,
    task: "greet",
    tasksDir: makeTasksDir(),
    out: tempDir(),
    client,
    model: "m-test",
  });
  assert.deepEqual(
    client.bodies.map((b) => (b.thinking as { type: string } | undefined)?.type),
    ["adaptive", "disabled", "adaptive", "disabled"],
  );
  for (const body of client.bodies) {
    assert.equal(body.model, "m-test");
    assert.equal(body.max_tokens, 8192);
  }
});

test("local-models AC9 artifact holds sessions, analysis, zero cost and ledger output tokens", async () => {
  const { artifactPath } = await runLocalThink({
    n: 2,
    task: "greet",
    tasksDir: makeTasksDir(),
    out: tempDir(),
    client: fake(GOOD),
    model: "m-test",
  });
  assert.ok(basename(artifactPath).startsWith("local-think-"));
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  assert.equal(artifact.sessions.length, 4);
  for (const s of artifact.sessions) {
    assert.equal(s.green, true);
    assert.equal(s.outputTokens, 20);
  }
  assert.equal(artifact.analysis.think.greenRate, 1);
  assert.equal(artifact.analysis.nothink.greenRate, 1);
  assert.equal(artifact.totalCostUsd, 0);
});

test("local-models AC11 unknown or empty arms are rejected", async () => {
  const tasksDir = makeTasksDir();
  await assert.rejects(
    runLocalThink({ arms: ["thnk" as ThinkArm], task: "greet", tasksDir, out: tempDir(), client: fake(GOOD) }),
    /unknown arm "thnk"/,
  );
  await assert.rejects(
    runLocalThink({ arms: [], task: "greet", tasksDir, out: tempDir(), client: fake(GOOD) }),
    /must not be empty/,
  );
});

test("local-models AC10 dead run only when live", async () => {
  const tasksDir = makeTasksDir();
  const base = { n: 1, task: "greet", tasksDir };

  const live = await runLocalThink({ ...base, out: tempDir(), client: fake(BAD), live: true });
  assert.equal(live.deadRun, true);

  const offline = await runLocalThink({ ...base, out: tempDir(), client: fake(BAD) });
  assert.equal(offline.deadRun, false);
});

test("local-models AC12 sessions count failed calls", async () => {
  const good = fake(GOOD);
  let calls = 0;
  const client: MessagesClient = {
    messages: {
      async create(body) {
        calls++;
        if (calls === 1) throw new Error("timeout");
        return good.messages.create(body);
      },
    },
  };
  const { artifactPath } = await runLocalThink({
    n: 1,
    task: "greet",
    tasksDir: makeTasksDir(),
    out: tempDir(),
    client,
  });
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  const think = artifact.sessions.find((s: { arm: string }) => s.arm === "think");
  const nothink = artifact.sessions.find((s: { arm: string }) => s.arm === "nothink");
  assert.equal(think.sessionIndex, 0);
  assert.equal(think.failedCalls, 1);
  assert.equal(think.green, true);
  assert.equal(nothink.sessionIndex, 0);
  assert.equal(nothink.failedCalls, 0);
  assert.equal(nothink.green, true);
});
