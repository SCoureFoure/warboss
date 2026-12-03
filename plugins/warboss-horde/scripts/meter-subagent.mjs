#!/usr/bin/env node
// warboss-horde automatic worker meter — runs as a SubagentStop hook.
//
// This is the structural fix for the metering hole: the manual `ledger.mjs add`
// path depends on the WARBOSS remembering to log. This script fires on EVERY
// subagent finish (no model discipline) and reads the authoritative source — the
// SUBAGENT's own transcript, which records per-message `usage` with the full
// input / output / cache split. That makes the USD accurate, not blended.
//
// Wired by hooks/hooks.json:
//   SubagentStop -> node "${CLAUDE_PLUGIN_ROOT}/scripts/meter-subagent.mjs"
// The hook hands us JSON on stdin: { transcript_path, cwd, session_id,
// agent_type, hook_event_name, ... }.
//
// IMPORTANT — which transcript to read. Some clients pass `transcript_path` =
// the SUBAGENT's own transcript; others pass the PARENT session transcript
// (basename == session_id) and store each subagent's transcript separately at
//   <dir>/<session_id>/subagents/agent-<id>.jsonl
// If we naively summed `transcript_path` when it is the parent, we would meter
// the WARBOSS's own (orchestrator) tokens at the wrong model AND re-sum the
// growing parent on every fire — multi-counting a dispatch by 50-100x. So:
//   - if transcript_path is the parent, redirect to its subagents/*.jsonl files;
//   - meter each subagent transcript under its OWN model;
//   - dedup by (agent_id, model) token total against the ledger so unchanged
//     re-fires are no-ops, while a grown transcript appends a corrected row.
//
// Invariant: a hook must NEVER break the session. Any error -> log to stderr and
// exit 0. A metering failure is a lost data point, not a broken turn.
//
// Pricing and transcript summing live in `cost-core.mjs`; boards re-price rows at
// read time from the token columns, so `est_usd` is a log-time snapshot only.
//
// Env knobs:
//   WARBOSS_LEDGER          override ledger file path
//   WARBOSS_METER_DOER_ONLY  if "1", only meter subagents whose agent_type
//                            contains "doer" (default: meter every subagent)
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

// agent_id for a transcript file: 'agent-a78f….jsonl' -> 'agent-a78f…'.
function agentIdFor(file) {
  return path.basename(file, path.extname(file));
}

// agent_type for a subagent file from its sibling meta.json, if present.
function agentTypeFor(file) {
  try {
    const meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return meta.agentType || meta.agent_type || '';
  } catch {
    return '';
  }
}

// Decide which transcript file(s) actually belong to subagents.
function resolveSubagentTranscripts(transcript, sessionId) {
  const base = path.basename(transcript, path.extname(transcript));
  // transcript_path is the SUBAGENT's own transcript -> meter it directly.
  if (!sessionId || base !== sessionId) return [transcript];
  // transcript_path is the PARENT session -> find the per-subagent transcripts.
  const subDir = path.join(path.dirname(transcript), base, 'subagents');
  let entries;
  try {
    entries = fs.readdirSync(subDir);
  } catch {
    return [];
  }
  return entries
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => path.join(subDir, f));
}

// Last-logged token total per `${agent_id}::${model}` -> an unchanged re-fire is
// a no-op, but a sibling that was logged mid-run and has since grown is re-metered
// (the ledger readers keep the LAST row per key).
function loggedTokens(ledgerFile) {
  const logged = new Map();
  let text;
  try {
    text = fs.readFileSync(ledgerFile, 'utf8');
  } catch {
    return logged;
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && r.agent_id) logged.set(`${r.agent_id}::${r.model}`, r.tokens);
    } catch {
      /* skip */
    }
  }
  return logged;
}

function main() {
  const raw = readStdin();
  if (!raw.trim()) return;

  let hook;
  try {
    hook = JSON.parse(raw);
  } catch {
    process.stderr.write('meter-subagent: hook payload not JSON\n');
    return;
  }

  const transcript = hook.transcript_path;
  if (!transcript || !fs.existsSync(transcript)) {
    // No transcript to read (e.g. older client) — nothing we can meter.
    return;
  }

  const doerOnly = process.env.WARBOSS_METER_DOER_ONLY === '1';
  const tiers = loadTiers();
  const ladder = Array.isArray(tiers.ladder) ? tiers.ladder : [];
  const ts = new Date().toISOString();

  const ledgerFile = ledgerFileFor(hook, process.env);
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });

  const logged = loggedTokens(ledgerFile);
  const files = resolveSubagentTranscripts(transcript, hook.session_id);

  for (const file of files) {
    const agentId = agentIdFor(file);

    // agent_type: prefer the file's own meta.json; fall back to the hook payload.
    const agentType = agentTypeFor(file) || hook.agent_type || hook.subagent_type || '';
    if (doerOnly && !String(agentType).toLowerCase().includes('doer')) continue;

    const byModel = sumByModel(file, tiers);
    if (byModel.size === 0) continue;

    for (const [model, u] of byModel) {
      const tokens = u.input + u.output + u.cache_read + u.cache_creation;
      const key = `${agentId}::${model}`;
      if (logged.has(key) && logged.get(key) === tokens) continue; // idempotent: totals unchanged
      const tier = tierForModel(ladder, model);
      const line = {
        ts,
        source: 'hook',
        session_id: hook.session_id,
        agent_type: agentType || undefined,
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
      logged.set(key, tokens);
    }
  }
}

try {
  main();
} catch (e) {
  // Never break the turn over a metering failure.
  process.stderr.write(`meter-subagent: ${e && e.message ? e.message : e}\n`);
}
process.exit(0);
