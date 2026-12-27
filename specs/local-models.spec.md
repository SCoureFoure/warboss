# Spec — Local models (Ollama) in the core harness

> Status: active · Feature: local-models · Added: 2026-12-26 · Maps to: agent layer + experiment runners
> Source of truth for driving a local Ollama model through the grunt layer, and for the local-think experiment.

## Requirement

The harness can drive a model served by a local Ollama server (Anthropic-compatible `/v1/messages`)
through the same `Agent` → `Ledger` path as Claude models, and can run an experiment that compares
thinking on against thinking off for that model, scored on correctness per second.

Why: measured 2026-12-26 on the desktop RTX 3060 (qwen3-14b, Claude Code driving it), thinking was
92% of generated tokens and the main wait, but turning it off made a one-shot arithmetic task wrong
3/3 times. The open question is whether the harness's judge → feedback → retry loop recovers the
correctness that thinking bought, at lower wall time. Two facts about Ollama shape the design:
a request with no `thinking` field still thinks (Ollama's default for qwen3), and an explicit
`thinking: {type: "disabled"}` is honoured. So "off" must be sent, never implied by omission.

## Constraints (inherited)

- **Cost-metered.** Local calls go through `Agent.generate` → `Ledger.record` like every other call.
  A local model is priced at $0 explicitly; it is never left unpriced.
- **Grunt is a doer, not a planner.** The agent stays one `messages.create`; the loop lives above it.
- **Hidden battery never leaks.** The local-think runner audits its prompt with `auditNoContamination`
  and judges hidden cases only after the loop ends.

## Decisions (pinned 2026-12-26)

- `ThinkingConfig` is a union: `{type: "adaptive", display?}` or `{type: "disabled"}`. (intent)
- `AgentDefaults.thinking` sets a per-agent default; a per-call `thinking` wins. No default and no
  per-call value means no `thinking` field (AC15 of membrane-core unchanged). (intent)
- `localModelSpec(id)` gives every rate 0, cache rates included, and labels `local:<id>`. (intent)
- `localClient(baseURL)` defaults to `WARBOSS_LOCAL_URL`, else `http://127.0.0.1:11434`; API key
  `"ollama"`; `maxRetries: 0` because `runLoop` already retries a failed call 3 times; `timeout`
  30 minutes because a thinking turn on the 3060 can run several minutes. (fiat: the timeout value)
- Thinking-on arm sends `{type: "adaptive"}`; thinking-off sends `{type: "disabled"}`. (intent)
- Sessions run one at a time (Ollama serves one request at a time with one cached prefix) and
  interleave arms: session 0 of every arm, then session 1 of every arm, so drift over the run
  (thermal, other load) hits both arms alike. (fiat: interleaving over arm-by-arm)
- Defaults: n = 5 per arm, task `duration-parse`, model `qwen3-14b-32k`, budget 5, maxTokens 8192
  (thinking tokens count against max_tokens; the loop default 2048 would truncate a thinking turn
  before the code block). (fiat: n and maxTokens)
- Correctness per second = `secPerGreen` = total session wall seconds ÷ green sessions, Infinity
  when no session is green (serialised as `null` in the JSON artifact). (intent)
- Dead run = live run with zero ledger calls, or every session's hidden score 0. Cost cannot signal
  a dead run here because local cost is always 0. (intent)

## Acceptance criteria (Given / When / Then)

1. AC1 — Given an Agent with `defaults.thinking = {type:"disabled"}`, when `generate` is called
   without `thinking`, then the request body carries `thinking: {type:"disabled"}`.
2. AC2 — Given the same Agent, when `generate` is called with `thinking: {type:"adaptive"}`, then
   the body carries `{type:"adaptive"}` (per-call wins).
3. AC3 — `localModelSpec("qwen3-14b-32k")` returns id `qwen3-14b-32k`, label `local:qwen3-14b-32k`,
   all four rates 0; `costOf` of any usage is 0.
4. AC4 — `localModelSpec("")` throws.
5. AC5 — `localClient("http://10.0.0.5:11434")` returns a client whose `baseURL` is that URL,
   `maxRetries` 0, `timeout` 1 800 000.
6. AC6 — `analyzeLocalThinkArm` on two sessions (green, 1 attempt, score 1, 10 000 ms, 100 output
   tokens) and (red, 5 attempts, score 0.5, 30 000 ms, 300 tokens) gives greenRate 0.5,
   meanFinalHiddenScore 0.75, meanAttempts 3, meanWallSec 20, secPerGreen 40, meanOutputTokens 200.
7. AC7 — `analyzeLocalThinkArm` with no green session gives secPerGreen Infinity; with no sessions,
   n 0 and every mean 0.
8. AC8 — `runLocalThink` with n 2 and both arms sends thinking types in the order adaptive,
   disabled, adaptive, disabled; every body carries the given model id and max_tokens 8192.
9. AC9 — `runLocalThink` writes `local-think-<ts>.json` with 4 sessions, per-arm analysis, ledger
   total cost 0, and per-session outputTokens taken from the ledger.
10. AC10 — `runLocalThink` with `live: true` and a client whose code fails every case reports
    `deadRun: true`; with `live` unset it reports `deadRun: false`.

11. AC11 — `runLocalThink` with an arm that is not `think` or `nothink`, or with an empty arm list,
    throws before writing anything. An unknown arm would send no `thinking` field, and Ollama would
    then think by default under a "nothink"-looking label.
12. AC12 — each session record carries `failedCalls` = the sum of its attempts' `failedTries`
    (loop-core rev 4), and its `wallMs` includes that failed time. A client that throws on its
    first call and then returns good code gives `failedCalls: 1` for the first session and 0 for
    the rest.

## Verifies-with

- Tests: `test/agent.test.ts` (AC1, AC2), `test/local.test.ts` (AC3–AC5),
  `test/local-think.test.ts` (AC6–AC12).
- Experiment: `npm run local-think` against the desktop Ollama. No pre-registered pass bar: the
  run measures the trade-off, and the owner decides per warboss tier from the numbers.
