#!/usr/bin/env node
// warboss-horde orchestrator meter — runs as a Stop hook (session end).
//
// The bet is correctness-per-DOLLAR, and the expensive half of that dollar is the
// WARBOSS's OWN deciding work — authoring the entropy out, judging, retrying. The
// SubagentStop meter (`meter-subagent.mjs`) deliberately skips the parent to avoid
// multi-counting a growing transcript on every subagent finish, so without this
// the ledger only ever sees the cheap (doer) half. This hook closes that hole:
// it fires ONCE at session end and meters the PARENT transcript's own assistant
// messages — the orchestrator's tokens — keyed by session_id so a re-fire is a
// no-op.
//
// Wired by hooks/hooks.json:
//   Stop -> node "${CLAUDE_PLUGIN_ROOT}/scripts/meter-orchestrator.mjs"
// Hook payload on stdin: { transcript_path, cwd, session_id, hook_event_name, ... }.
//
// What it meters: ONLY the assistant messages in the PARENT transcript itself
// (transcript whose basename == session_id). Subagent tokens live in separate
// per-subagent transcripts and are metered by meter-subagent.mjs — they are NOT
// in the parent transcript, so there is no double-count to subtract.
//
// Invariant: a hook must NEVER break the session. Any error -> stderr, exit 0.
//
// Pricing and transcript summing live in `cost-core.mjs`; boards re-price rows at
// read time from the token columns, so `est_usd` is a log-time snapshot only.
//
// Env knobs:
//   WARBOSS_LEDGER  override ledger file path
// Ledger location: the session's starting cwd (scripts/ledger-path.mjs), not the live cwd.

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { sumTranscript, tierForModel } from './cost-core.mjs';
import { ledgerFileFor } from './ledger-path.mjs';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function loadTiers() {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'tiers.json'), 'utf8'));
  } catch {
    return {};
  }
}

// Sum usage per model across the assistant messages of one transcript file
// (summing and pricing delegated to cost-core.mjs sumTranscript).
function sumByModel(file, tiers) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return new Map();
  }
  return sumTranscript(text, tiers);
}

// Orchestrator agent_id: stable per session. The Stop hook fires once per turn
// and the parent transcript GROWS across the session, so we append a fresh
// cumulative snapshot each fire under the SAME agent_id. `ledger.mjs summary`
// keeps the last row per (agent_id, model), collapsing the snapshots to the
// final total — the same snapshot-then-dedup pattern the subagent meter relies on.
function orchestratorIdFor(sessionId) {
  return `orchestrator-${sessionId}`;
}

function main() {
  const raw = readStdin();
  if (!raw.trim()) return;

  let hook;
  try {
    hook = JSON.parse(raw);
  } catch {
    process.stderr.write('meter-orchestrator: hook payload not JSON\n');
    return;
  }

  const transcript = hook.transcript_path;
  if (!transcript || !fs.existsSync(transcript)) return;

  // Only meter the PARENT transcript. If basename != session_id this Stop fired
  // for something that is not the top session — nothing for us to do.
  const base = path.basename(transcript, path.extname(transcript));
  if (hook.session_id && base !== hook.session_id) return;

  const tiers = loadTiers();
  const ladder = Array.isArray(tiers.ladder) ? tiers.ladder : [];
  const ts = new Date().toISOString();

  const ledgerFile = ledgerFileFor(hook, process.env);
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });

  const byModel = sumByModel(transcript, tiers);
  if (byModel.size === 0) return;

  const agentId = orchestratorIdFor(hook.session_id || base);
  for (const [model, u] of byModel) {
    const tokens = u.input + u.output + u.cache_read + u.cache_creation;
    const tier = tierForModel(ladder, model);
    const line = {
      ts,
      source: 'hook',
      session_id: hook.session_id,
      agent_type: 'warboss-orchestrator',
      agent_id: agentId,
      model,
      ...(tier ? { tier } : {}),
      tokens,
      input: u.input,
      output: u.output,
      cache_read: u.cache_read,
      cache_creation: u.cache_creation,
      cache_creation_1h: u.cache_creation_1h,
      web_search_requests: u.web_search_requests,
      ...(u.buckets ? { buckets: u.buckets } : {}),
      est_usd: u.usd === null ? null : Number(u.usd.toFixed(6)),
    };
    fs.appendFileSync(ledgerFile, JSON.stringify(line) + '\n');
  }
}

try {
  main();
} catch (e) {
  process.stderr.write(`meter-orchestrator: ${e && e.message ? e.message : e}\n`);
}
process.exit(0);
