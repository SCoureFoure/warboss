import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Agent, GRUNT_DOGMA, type MessagesClient, type ThinkingConfig } from "../agent.ts";
import { Ledger } from "../cost.ts";
import { jsonlFileSink } from "../ledger-sink.ts";
import { localClient, localModelSpec } from "../local.ts";
import { judge } from "../runner.ts";
import { loadTask, auditNoContamination, type HiddenCase } from "./task.ts";
import { buildPrompt } from "./arms.ts";
import type { Contract } from "../contract.ts";
import { runLoop } from "../loop.ts";
import type { LoopResult } from "../loop.ts";

export type ThinkArm = "think" | "nothink";
export const THINK_CONFIG: Readonly<Record<ThinkArm, ThinkingConfig>> = {
  think: { type: "adaptive" },
  nothink: { type: "disabled" },
};
export const LOCAL_BUDGET = 5;
export const DEFAULT_MAX_TOKENS = 8192;
export const DEFAULT_MODEL = "qwen3-14b-32k";

const _thisDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TASKS_DIR = join(_thisDir, "..", "..", "tasks");

export interface LocalSessionRecord {
  readonly arm: ThinkArm;
  readonly sessionIndex: number;
  readonly model: string;
  readonly attempts: number;
  readonly stalled: boolean;
  readonly green: boolean;
  readonly finalCode: string | undefined;
  readonly finalScore: number;
  readonly wallMs: number;
  readonly outputTokens: number;
  readonly failedCalls: number;
}

export interface LocalArmAnalysis {
  readonly arm: string;
  readonly n: number;
  readonly greenRate: number;
  readonly meanFinalHiddenScore: number;
  readonly meanAttempts: number;
  readonly meanWallSec: number;
  readonly secPerGreen: number;
  readonly meanOutputTokens: number;
}

export interface RunLocalThinkOptions {
  n?: number;
  arms?: ThinkArm[];
  task?: string;
  model?: string;
  out?: string;
  client?: MessagesClient;
  tasksDir?: string;
  live?: boolean;
  maxTokens?: number;
}

async function runSession(
  agent: Agent,
  ledger: Ledger,
  initialPrompt: string,
  arm: ThinkArm,
  sessionIndex: number,
  model: string,
  taskName: string,
  grader: Contract,
  hidden: readonly HiddenCase[],
  maxTokens: number,
): Promise<LocalSessionRecord> {
  const loopResult: LoopResult = await runLoop({
    agent,
    contract: grader,
    prompt: initialPrompt,
    granularity: "full",
    budget: LOCAL_BUDGET,
    system: GRUNT_DOGMA,
    maxTokens,
    kind: "grunt.generate",
    tags: { arm, task: taskName, sessionIndex },
  });

  let finalScore = 0;

  if (loopResult.finalCode !== undefined) {
    const finalJudge = judge(grader, loopResult.finalCode, {
      battery: hidden as unknown as import("../contract.ts").ContractCase[],
      expectedHash: grader.hash,
    });
    finalScore = finalJudge.score;
  }

  return {
    arm,
    sessionIndex,
    model,
    attempts: loopResult.attemptsUsed,
    stalled: loopResult.status === "stalled",
    green: loopResult.green,
    finalCode: loopResult.finalCode,
    finalScore,
    wallMs: loopResult.wallMs,
    outputTokens: ledger.totals({ arm, sessionIndex }).outputTokens,
    failedCalls: loopResult.attempts.reduce((s, a) => s + a.failedTries, 0),
  };
}

export function analyzeLocalThinkArm(
  arm: string,
  sessions: readonly Pick<
    LocalSessionRecord,
    "green" | "attempts" | "finalScore" | "wallMs" | "outputTokens"
  >[],
): LocalArmAnalysis {
  const n = sessions.length;
  if (n === 0) {
    return {
      arm,
      n: 0,
      greenRate: 0,
      meanFinalHiddenScore: 0,
      meanAttempts: 0,
      meanWallSec: 0,
      secPerGreen: Infinity,
      meanOutputTokens: 0,
    };
  }
  const greenCount = sessions.filter((s) => s.green).length;
  const totalAttempts = sessions.reduce((s, r) => s + r.attempts, 0);
  const totalHiddenScore = sessions.reduce((s, r) => s + r.finalScore, 0);
  const totalWallMs = sessions.reduce((s, r) => s + r.wallMs, 0);
  const totalOutputTokens = sessions.reduce((s, r) => s + r.outputTokens, 0);

  return {
    arm,
    n,
    greenRate: greenCount / n,
    meanFinalHiddenScore: totalHiddenScore / n,
    meanAttempts: totalAttempts / n,
    meanWallSec: totalWallMs / n / 1000,
    secPerGreen: greenCount > 0 ? totalWallMs / 1000 / greenCount : Infinity,
    meanOutputTokens: totalOutputTokens / n,
  };
}

export async function runLocalThink(
  opts: RunLocalThinkOptions = {},
): Promise<{ deadRun: boolean; artifactPath: string }> {
  const n = opts.n ?? 5;
  const arms: ThinkArm[] = opts.arms ?? ["think", "nothink"];
  if (arms.length === 0) {
    throw new Error("local-think: arms must not be empty");
  }
  for (const arm of arms) {
    if (!Object.hasOwn(THINK_CONFIG, arm)) {
      throw new Error(`local-think: unknown arm "${arm}" (expected think or nothink)`);
    }
  }
  const taskName = opts.task ?? "duration-parse";
  const model = opts.model ?? DEFAULT_MODEL;
  const outDir = opts.out ?? "runs";
  const tasksDir = opts.tasksDir ?? DEFAULT_TASKS_DIR;
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const client: MessagesClient = opts.client ?? localClient();

  const task = loadTask(join(tasksDir, taskName));
  const initialPrompt = buildPrompt("B", task);
  auditNoContamination([initialPrompt], task.hidden);

  const ts = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");

  await mkdir(outDir, { recursive: true });
  const ledger = new Ledger(jsonlFileSink(join(outDir, `cost-ledger-${ts}.jsonl`)));

  const agents = new Map<ThinkArm, Agent>(
    arms.map((arm) => [
      arm,
      new Agent(localModelSpec(model), ledger, { client, thinking: THINK_CONFIG[arm] }),
    ]),
  );

  // Sequential and interleaved by arm: the local server serves one request at a time.
  const sessions: LocalSessionRecord[] = [];
  for (let i = 0; i < n; i++) {
    for (const arm of arms) {
      sessions.push(
        await runSession(
          agents.get(arm)!,
          ledger,
          initialPrompt,
          arm,
          i,
          model,
          taskName,
          task.grader,
          task.hidden,
          maxTokens,
        ),
      );
    }
  }

  const analysisByArm = new Map<ThinkArm, LocalArmAnalysis>(
    arms.map((arm) => [
      arm,
      analyzeLocalThinkArm(arm, sessions.filter((s) => s.arm === arm)),
    ]),
  );

  const totals = ledger.totals();

  const deadRun =
    opts.live === true &&
    (totals.calls === 0 || sessions.every((s) => s.finalScore === 0));

  const artifact = {
    config: { n, arms, task: taskName, model, budget: LOCAL_BUDGET, maxTokens },
    graderHash: task.grader.hash,
    sessions,
    analysis: Object.fromEntries(analysisByArm),
    ledger: ledger.toJSON(),
    totalCostUsd: totals.costUsd,
    deadRun,
  };

  const artifactPath = join(outDir, `local-think-${ts}.json`);
  await writeFile(artifactPath, JSON.stringify(artifact, null, 2));

  for (const arm of arms) {
    const a = analysisByArm.get(arm)!;
    console.log(
      `Arm ${arm}: green=${a.greenRate.toFixed(2)}` +
        ` hiddenScore=${a.meanFinalHiddenScore.toFixed(3)}` +
        ` meanAttempts=${a.meanAttempts.toFixed(2)}` +
        ` meanWall=${a.meanWallSec.toFixed(1)}s` +
        ` secPerGreen=${a.secPerGreen === Infinity ? "∞" : a.secPerGreen.toFixed(1)}` +
        ` meanOutTok=${a.meanOutputTokens.toFixed(0)}` +
        ` failedCalls=${sessions
          .filter((s) => s.arm === arm)
          .reduce((s, r) => s + r.failedCalls, 0)}`,
    );
  }
  console.log(`\nArtifact:   ${artifactPath}`);

  if (deadRun) {
    process.stderr.write(
      "\n!!! DEAD RUN — harness defect suspected: live run with zero ledger calls or all-zero scores. Artifact written as evidence.\n",
    );
  }

  return { deadRun, artifactPath };
}

// CLI entry
if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const getArg = (flag: string, def: string): string => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] !== undefined ? args[idx + 1]! : def;
  };

  const opts: RunLocalThinkOptions = {
    n: parseInt(getArg("--n", "5"), 10),
    arms: getArg("--arms", "think,nothink")
      .split(",")
      .map((s) => s.trim() as ThinkArm),
    task: getArg("--task", "duration-parse"),
    model: getArg("--model", DEFAULT_MODEL),
    out: getArg("--out", "runs"),
    maxTokens: parseInt(getArg("--max-tokens", String(DEFAULT_MAX_TOKENS)), 10),
    live: true,
  };

  runLocalThink(opts)
    .then(({ deadRun }) => {
      if (deadRun) process.exit(1);
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
