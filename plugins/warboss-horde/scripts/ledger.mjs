#!/usr/bin/env node
// warboss-horde cost ledger.
//
// The plugin is doctrine-only — the WARBOSS (main agent) dispatches the `doer`
// via Claude Code's Agent tool and gets `subagent_tokens` + the chosen model
// back in the result. This script is how that fact gets PERSISTED: one
// crash-safe JSON line per dispatch, mirroring the harness's `jsonlFileSink`.
//
// Usage:
//   node ledger.mjs add '<json>'              append one dispatch record (see fields below)
//   node ledger.mjs annotate <agent_id> '<json>'  attach a judge verdict to a dispatch
//   node ledger.mjs summary                   per-model + per-tier board from the ledger
//   node ledger.mjs advise                    per-tier economics + retry-vs-lift routing advice
//   node ledger.mjs run start '<json>'        open a stamped run ({"task":"<slug>"})
//   node ledger.mjs run end '<json>'          close it ({"outcome":"green|red|abandoned","escalations"?,"note"?})
//   node ledger.mjs run defect '<json>'       log a defect the owner found in a green run ({"run_id":"<id>|latest","what":"..."})
//   node ledger.mjs run status                open run or "no open run"
//   node ledger.mjs runs [--json]             per-run board + per-skill-version scorecard
//   node ledger.mjs runs --root <dir> [--json]  merged board of every repo under <dir>
//
// Run options: --runs <path> (default: $WARBOSS_RUNS, else ledger dir / runs.jsonl),
//   --plugin-root <dir> (stamp source override; tests only), --json.
//   --root <dir> (runs only; not with --file/--runs/--verdicts; ignores WARBOSS_* file overrides).
//
// Options (any subcommand):
//   --file <path>      ledger file (default: $WARBOSS_LEDGER, else ./.warboss-horde/ledger.jsonl)
//   --verdicts <path>  verdicts file (default: ledger dir / verdicts.jsonl)
//   --tiers <path>     tiers.json for prices (default: ../tiers.json next to this script)
//
// `add` payload — required: model, tokens. Optional: task, slice, rung, tier,
// tool_uses, duration_ms, round, verdict. The script stamps `ts` (ISO) and
// computes `est_usd` from the price map. Malformed input is rejected (exit 1):
// an un-costed call is never silently logged as free.
//
// `annotate <agent_id> '<json>'` — the cost ledger is machine truth (tokens), but
// whether a dispatch was GREEN, which RETRY round it was, and which root CAUSE a
// red had are JUDGE truth, known only to the WARBOSS after it runs the verify
// command. The hook can't see them. So the WARBOSS records them here, keyed by the
// dispatch's `agent_id`, into a sibling `verdicts.jsonl`. `summary` left-joins the
// two. Payload fields (all optional except by convention): verdict (green|red),
// round (1-based), cause (test_wrong|under_decided|wrong_rung|worker_miss),
// note (required on red: one line — what was expected, what happened, what
// would have prevented it), slice, task. The cost ledger is never mutated — verdicts live in their own file.

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import crypto from 'node:crypto';
import { ownerDir } from './ledger-path.mjs';
import { versionStamp, DEFAULT_PLUGIN_ROOT } from './run-stamp.mjs';
import {
  rowUsd, roleOf, tierOf, parseLedgerText, sumUsd, fmtUsd, blendedUsdPerM,
} from './cost-core.mjs';
import { discoverHordes } from './discover.mjs';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') out.file = argv[++i];
    else if (a === '--verdicts') out.verdicts = argv[++i];
    else if (a === '--tiers') out.tiers = argv[++i];
    else if (a === '--runs') out.runs = argv[++i];
    else if (a === '--plugin-root') out.pluginRoot = argv[++i];
    else if (a === '--root') out.root = argv[++i] ?? '';
    else if (a === '--json') out.json = true;
    else out._.push(a);
  }
  return out;
}

function ledgerPath(args) {
  if (args.file) return path.resolve(args.file);
  if (process.env.WARBOSS_LEDGER) return path.resolve(process.env.WARBOSS_LEDGER);
  return path.resolve(ownerDir(process.cwd()), '.warboss-horde', 'ledger.jsonl');
}

function verdictsPath(args) {
  if (args.verdicts) return path.resolve(args.verdicts);
  if (process.env.WARBOSS_VERDICTS) return path.resolve(process.env.WARBOSS_VERDICTS);
  return path.resolve(path.dirname(ledgerPath(args)), 'verdicts.jsonl');
}

function loadTiers(args) {
  const tiersPath = args.tiers
    ? path.resolve(args.tiers)
    : path.resolve(__dirname, '..', 'tiers.json');
  try {
    return JSON.parse(fs.readFileSync(tiersPath, 'utf8')) || {};
  } catch {
    return {};
  }
}

const ladderOf = (tiers) => (Array.isArray(tiers.ladder) ? tiers.ladder : []);

function die(msg) {
  process.stderr.write(`ledger: ${msg}\n`);
  process.exit(1);
}

// --root is a read-only merged board: refuse any combination that would mix in
// single-file overrides, before anything is written to stdout.
function checkRoot(args, cmd) {
  if (args.root === undefined) return;
  if (cmd !== 'runs') die("--root is only valid with 'runs'");
  if (args.file !== undefined || args.runs !== undefined || args.verdicts !== undefined) {
    die('--root cannot be combined with --file, --runs or --verdicts');
  }
  const isDir = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (args.root === '' || !isDir(path.resolve(args.root))) die('--root needs an existing directory');
}

function cmdAdd(args) {
  const raw = args._[1];
  if (!raw) die('add needs a JSON payload: node ledger.mjs add \'{"model":"haiku","tokens":7172}\'');

  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (e) {
    die(`payload is not valid JSON: ${e.message}`);
  }
  if (!rec || typeof rec !== 'object') die('payload must be a JSON object');
  if (typeof rec.model !== 'string' || rec.model.length === 0) die('payload.model (string) is required');
  if (typeof rec.tokens !== 'number' || !Number.isFinite(rec.tokens) || rec.tokens < 0) {
    die('payload.tokens (non-negative number) is required');
  }

  const tiers = loadTiers(args);
  const p = blendedUsdPerM(tiers, rec.model);
  const line = {
    ts: new Date().toISOString(),
    ...rec,
    est_usd: p === null ? null : Number(((rec.tokens / 1e6) * p).toFixed(6)),
  };

  const file = ledgerPath(args);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');

  const usd = line.est_usd === null ? 'n/a (no price)' : `$${line.est_usd}`;
  process.stdout.write(`logged: ${line.model} ${line.tokens} tok → ${usd}  [${file}]\n`);
}

const VERDICTS = new Set(['green', 'red']);
const CAUSES = new Set(['test_wrong', 'under_decided', 'wrong_rung', 'worker_miss']);

// Newest doer dispatch in the ledger that has no verdict yet. Lets the WARBOSS
// say `annotate latest '{...}'` right after judging, without hunting the agent_id.
function latestUnjudgedAgentId(args) {
  const file = ledgerPath(args);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    die(`no ledger at ${file} — cannot resolve 'latest'`);
  }
  const judged = new Set(loadVerdicts(verdictsPath(args)).keys());
  const candidates = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (!r || !r.agent_id) continue;
    if (roleOf(r) !== 'doer') continue; // judge doers only — orchestrator, runner and other subagents carry no verdict
    if (judged.has(r.agent_id)) continue;
    candidates.push(r);
  }
  if (candidates.length === 0) die("no un-judged doer dispatch found to annotate as 'latest'");
  let maxTs = null;
  for (const r of candidates) {
    const ts = String(r.ts || '');
    if (maxTs === null || ts > maxTs) maxTs = ts;
  }
  // Several distinct agents metered in one hook run can share the newest ts;
  // refuse rather than let file order pick the verdict's target.
  const tied = [...new Set(candidates.filter((r) => String(r.ts || '') === maxTs).map((r) => r.agent_id))];
  if (tied.length > 1) {
    die(`'latest' is ambiguous — ${tied.length} un-judged dispatches share ts ${maxTs}: ${tied.join(', ')}. Name one explicitly: annotate <agent_id> '<json>'`);
  }
  return tied[0];
}

function cmdAnnotate(args) {
  let agentId = args._[1];
  const raw = args._[2];
  if (!agentId) die('annotate needs an agent_id (or "latest"): node ledger.mjs annotate <agent_id> \'{"verdict":"green"}\'');
  if (!raw) die('annotate needs a JSON payload: node ledger.mjs annotate <agent_id> \'{"verdict":"green","round":1}\'');
  if (agentId === 'latest') agentId = latestUnjudgedAgentId(args);

  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (e) {
    die(`payload is not valid JSON: ${e.message}`);
  }
  if (!rec || typeof rec !== 'object') die('payload must be a JSON object');
  if (rec.verdict !== undefined && !VERDICTS.has(rec.verdict)) {
    die(`payload.verdict must be one of: ${[...VERDICTS].join(', ')}`);
  }
  if (rec.cause !== undefined && !CAUSES.has(rec.cause)) {
    die(`payload.cause must be one of: ${[...CAUSES].join(', ')}`);
  }
  if (rec.round !== undefined && (!Number.isInteger(rec.round) || rec.round < 1)) {
    die('payload.round must be a positive integer');
  }
  if (rec.verdict === 'red' && (typeof rec.note !== 'string' || rec.note.trim() === '')) {
    die('a red verdict needs payload.note: one line, what was expected, what happened, what would have prevented it');
  }

  const line = { ts: new Date().toISOString(), agent_id: agentId, ...rec };
  const file = verdictsPath(args);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  process.stdout.write(`annotated: ${agentId} ${rec.verdict || '?'}${rec.round ? ` r${rec.round}` : ''}${rec.cause ? ` (${rec.cause})` : ''}  [${file}]\n`);
}

// Last verdict per agent_id (later annotate wins) keyed for the summary join.
function loadVerdicts(file) {
  const byId = new Map();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return byId;
  }
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l);
      if (r && r.agent_id) byId.set(r.agent_id, r);
    } catch {
      /* skip */
    }
  }
  return byId;
}

// Read the ledger via the shared core parser (drops synthetic rows, dedups hook
// rows, counts malformed lines). Shared by `summary` and `advise`. Dies (exit 1)
// on a missing or empty ledger.
function loadRows(args) {
  const file = ledgerPath(args);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    die(`no ledger at ${file}`);
  }
  const { rows, malformed } = parseLedgerText(text);
  if (rows.length === 0) die(`ledger empty at ${file}`);
  return { rows, malformed };
}

const malformedLine = (n) => `⚠ malformed lines skipped: ${n} — totals are partial\n`;

// Order LOW, MID, HIGH, then anything else, then untiered.
const TIER_ORDER = ['LOW', 'MID', 'HIGH'];
const tierRank = (t) => {
  if (t === 'untiered') return 100;
  const i = TIER_ORDER.indexOf(t);
  return i < 0 ? 99 : i;
};
const byTierOrder = (a, b) => tierRank(a) - tierRank(b);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function cmdSummary(args) {
  const file = ledgerPath(args);
  const { rows, malformed } = loadRows(args);
  const tiers = loadTiers(args);
  const ladder = ladderOf(tiers);
  const S = (rs) => sumUsd(rs, tiers);
  const tierFor = (r) => tierOf(r, ladder);

  const pad = (s, n) => String(s).padEnd(n);
  const padl = (s, n) => String(s).padStart(n);
  const out = (s) => process.stdout.write(s);

  out(`warboss-horde ledger — ${file}\n`);
  out(`${rows.length} rows\n`);
  if (malformed > 0) out(malformedLine(malformed));

  // --- Spend by model ---------------------------------------------------------
  const byModel = new Map();
  for (const r of rows) {
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model).push(r);
  }
  const fresh = (rs) => rs.reduce(
    (s, r) => s + (typeof r.input === 'number' ? num(r.input) + num(r.output) + num(r.cache_creation) : num(r.tokens)),
    0
  );
  const cacheRead = (rs) => rs.reduce((s, r) => s + num(r.cache_read), 0);
  const modelLine = (label, rs) =>
    `${pad(label, 26)}${padl(rs.length, 6)}${padl(fresh(rs), 14)}${padl(cacheRead(rs), 16)}  ${fmtUsd(S(rs))}\n`;

  out('\nspend by model (API-equivalent $, priced now from tiers.json)\n');
  out(`${pad('model', 26)}${padl('rows', 6)}${padl('fresh_tok', 14)}${padl('cache_read_tok', 16)}  usd\n`);
  for (const [model, rs] of byModel) out(modelLine(model, rs));
  out(modelLine('TOTAL', rows));
  const all = S(rows);
  if (all.approx > 0) out(`≈ ${all.approx} row(s) predate the 1h cache-write split; shown as a 5m–1h range.\n`);
  if (all.blended > 0) out(`~ ${all.blended} row(s) priced with the manual blend (tiers.json blend).\n`);
  if (all.unpriced > 0) {
    const models = [];
    for (const r of rows) {
      if (rowUsd(r, tiers).kind === 'unpriced' && !models.includes(r.model)) models.push(r.model);
    }
    out(`⚠ ${all.unpriced} row(s) unpriced — no tiers.json price for: ${models.join(', ')}\n`);
  }
  out(
    '$ is API-equivalent list price, not subscription cash. fresh = input + output + cache writes; ' +
    'cache_read is billed at 2.5–10% of the input rate.\n'
  );

  // --- Spend by tier ----------------------------------------------------------
  const rowsByTier = new Map();
  for (const r of rows) {
    const t = tierFor(r);
    if (!rowsByTier.has(t)) rowsByTier.set(t, []);
    rowsByTier.get(t).push(r);
  }
  const shareBounds = (tRows) => {
    const T = S(tRows);
    const lod = T.low + (all.high - T.high);
    const hid = T.high + (all.low - T.low);
    return { lo: lod === 0 ? 0 : T.low / lod, hi: hid === 0 ? 0 : T.high / hid };
  };
  const pct = ({ lo, hi }) => {
    const a = (100 * lo).toFixed(0);
    const b = (100 * hi).toFixed(0);
    return a === b ? `${a}%` : `${a}–${b}%`;
  };
  const tierNames = [...rowsByTier.keys()].sort(byTierOrder);

  out('\nspend by tier (all rows)\n');
  out(`${pad('tier', 12)}${padl('$%', 8)}  usd\n`);
  for (const t of tierNames) {
    const tRows = rowsByTier.get(t);
    out(`${pad(t, 12)}${padl(pct(shareBounds(tRows)), 8)}  ${fmtUsd(S(tRows))}\n`);
  }
  const highRows = rowsByTier.get('HIGH');
  out(`HIGH share of spend: ${highRows ? pct(shareBounds(highRows)) : '0%'}\n`);
  const untieredRows = rowsByTier.get('untiered');
  if (untieredRows) {
    const models = [...new Set(untieredRows.map((r) => r.model))];
    out(`⚠ untiered: ${models.join(', ')} — not on the tiers.json ladder; add each as a rung.\n`);
  }

  // --- Doer band (the thesis check: is the cheapest rung doing the work?) -----
  const doerRows = rows.filter((r) => roleOf(r) === 'doer');
  const runnerRows = rows.filter((r) => roleOf(r) === 'runner');
  const otherRows = rows.filter((r) => roleOf(r) === 'other');
  const orchRows = rows.filter((r) => roleOf(r) === 'orchestrator');

  if (doerRows.length > 0) {
    const doerByTier = new Map();
    for (const r of doerRows) {
      const t = tierFor(r);
      if (!doerByTier.has(t)) doerByTier.set(t, []);
      doerByTier.get(t).push(r);
    }
    out('\ntier split (doer dispatches — the "do" band)\n');
    out(`${pad('tier', 12)}${padl('dispatches', 12)}${padl('disp%', 8)}  usd\n`);
    for (const t of [...doerByTier.keys()].sort(byTierOrder)) {
      const tRows = doerByTier.get(t);
      const share = `${((100 * tRows.length) / doerRows.length).toFixed(0)}%`;
      out(`${pad(t, 12)}${padl(tRows.length, 12)}${padl(share, 8)}  ${fmtUsd(S(tRows))}\n`);
    }
    const low = doerByTier.get('LOW');
    const lowShare = low ? (100 * low.length) / doerRows.length : 0;
    out(`LOW-share: ${lowShare.toFixed(0)}% of doer dispatches`);
    out(lowShare < 25 ? '  ⚠ ladder under-exploited — author entropy further down\n' : '\n');
  }
  if (runnerRows.length > 0) {
    out(`runner band (verify/ops execution): ${runnerRows.length} dispatches, ${fmtUsd(S(runnerRows))}\n`);
  }
  if (otherRows.length > 0) {
    const types = [...new Set(otherRows.map((r) => r.agent_type))].sort().join(', ');
    out(`other subagents: ${otherRows.length} dispatches, ${fmtUsd(S(otherRows))} (${types}) — not counted as doers\n`);
  }

  // --- Decide : Do ratio (both bands of correctness-per-dollar) ---------------
  const verdicts = loadVerdicts(verdictsPath(args));
  const D = S(orchRows);
  const Do = S(rows.filter((r) => roleOf(r) !== 'orchestrator'));
  out('\ndecide : do (API-equivalent $)\n');
  out(`  decide (orchestrator): ${fmtUsd(D)}\n`);
  out(
    `  do: doer ${fmtUsd(S(doerRows))} + runner ${fmtUsd(S(runnerRows))} + other ${fmtUsd(S(otherRows))} = ${fmtUsd(Do)}\n`
  );
  if (orchRows.length === 0) {
    out('  ⚠ no orchestrator rows — decide cost uncaptured (run with the Stop meter wired). Use /cost for the whole-session figure.\n');
  } else if (D.unpriced + Do.unpriced > 0) {
    out(`  ratio decide:do withheld — ${D.unpriced + Do.unpriced} unpriced row(s) (decide ${D.unpriced}, do ${Do.unpriced})\n`);
  } else if (Do.low > 0) {
    const lo = (D.low / Do.high).toFixed(2);
    const hi = (D.high / Do.low).toFixed(2);
    out(`  ratio decide:do = ${lo === hi ? lo : `${lo}–${hi}`} : 1\n`);
  }
  const greens = doerRows.filter((r) => {
    const v = verdicts.get(r.agent_id);
    return v && v.verdict === 'green';
  }).length;
  if (orchRows.length > 0 && greens > 0) {
    if (D.unpriced > 0) {
      out(`  decide $ per green slice: withheld — decide side has ${D.unpriced} unpriced row(s)\n`);
    } else {
      out(
        `  decide $ per green slice: ${fmtUsd(D)} / ${greens} greens = ` +
        `${fmtUsd({ low: D.low / greens, high: D.high / greens, unpriced: 0 })}\n`
      );
    }
  }

  // --- Verdict board (judge truth, joined from verdicts.jsonl) ----------------
  if (verdicts.size > 0) {
    let green = 0, red = 0, annotated = 0;
    const causes = new Map();
    for (const r of doerRows) {
      const v = verdicts.get(r.agent_id);
      if (!v || !v.verdict) continue;
      annotated += 1;
      if (v.verdict === 'green') green += 1;
      else {
        red += 1;
        const c = v.cause || 'unspecified';
        causes.set(c, (causes.get(c) || 0) + 1);
      }
    }
    out('\nverdict board (annotated doer dispatches)\n');
    out(`  annotated: ${annotated}/${doerRows.length}   green: ${green}   red: ${red}\n`);
    if (green > 0) {
      out(`  tries-per-green: ${(annotated / green).toFixed(2)}\n`);
    }
    if (causes.size > 0) {
      const hist = [...causes.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}=${n}`).join('  ');
      out(`  red causes: ${hist}\n`);
    }
  }
}

// Minimum green verdicts a tier needs before its economics are trusted enough
// to drive a retry-vs-lift call.
const MIN_GREENS = 3;

function cmdAdvise(args) {
  const file = ledgerPath(args);
  const { rows, malformed } = loadRows(args);
  const tiers = loadTiers(args);
  const ladder = ladderOf(tiers);

  const doerRows = rows.filter((r) => roleOf(r) === 'doer');
  if (doerRows.length === 0) die('no doer rows in ledger — nothing to advise on');

  const verdicts = loadVerdicts(verdictsPath(args));

  const pad = (s, n) => String(s).padEnd(n);
  const padl = (s, n) => String(s).padStart(n);

  // --- Per-tier economics: dispatches, tokens, verdict counts, spend ----------
  const byTier = new Map();
  for (const r of doerRows) {
    const t = tierOf(r, ladder);
    const m = byTier.get(t) || {
      rows: [],
      dispatches: 0,
      tokens: 0,
      annotated: 0,
      greens: 0,
      reds: 0,
    };
    m.rows.push(r);
    m.dispatches += 1;
    m.tokens += r.tokens || 0;
    const v = verdicts.get(r.agent_id);
    if (v && v.verdict) {
      m.annotated += 1;
      if (v.verdict === 'green') m.greens += 1;
      else m.reds += 1;
    }
    byTier.set(t, m);
  }

  // Derived, per tier — only when the denominator is non-zero. Each $ is a
  // low/high pair (they differ only for legacy rows without the 1h cache split).
  const derived = new Map();
  for (const [t, m] of byTier) {
    const s = sumUsd(m.rows, tiers);
    m.unpriced = s.unpriced;
    const triesPerGreen = m.greens > 0 ? m.annotated / m.greens : null;
    const perDisp = m.dispatches > 0 ? { low: s.low / m.dispatches, high: s.high / m.dispatches } : null;
    const perGreen = triesPerGreen !== null && perDisp !== null
      ? { low: perDisp.low * triesPerGreen, high: perDisp.high * triesPerGreen }
      : null;
    derived.set(t, { triesPerGreen, perDisp, perGreen });
  }

  const tierList = [...byTier.keys()].sort(byTierOrder);

  const dollars = (v, partial) => {
    const lo = v.low.toFixed(4);
    const hi = v.high.toFixed(4);
    return `$${lo}${lo === hi ? '' : `–$${hi}`}${partial ? ' (partial)' : ''}`;
  };

  process.stdout.write(`warboss-horde advise — ${file}\n`);
  if (malformed > 0) process.stdout.write(malformedLine(malformed));
  process.stdout.write('\n');
  process.stdout.write('tier economics (doer dispatches, joined with verdicts)\n');
  process.stdout.write(
    `${pad('tier', 12)}${padl('disp', 6)}${padl('annot', 7)}${padl('green', 7)}${padl('red', 5)}` +
    `${padl('tries/green', 13)}${padl('$/disp', 9)}${padl('$/green', 9)}\n`
  );
  for (const t of tierList) {
    const m = byTier.get(t);
    const d = derived.get(t);
    const partial = m.unpriced > 0;
    const tries = d.triesPerGreen === null ? '—' : d.triesPerGreen.toFixed(2);
    const perDisp = d.perDisp === null ? '—' : dollars(d.perDisp, partial);
    const perGreen = d.perGreen === null ? '—' : dollars(d.perGreen, partial);
    process.stdout.write(
      `${pad(t, 12)}${padl(m.dispatches, 6)}${padl(m.annotated, 7)}${padl(m.greens, 7)}${padl(m.reds, 5)}` +
      `${padl(tries, 13)}${padl(perDisp, 9)}${padl(perGreen, 9)}\n`
    );
  }

  // --- Advice: retry-vs-lift for each adjacent ladder-tier pair with dispatches
  const ladderTiers = ladder.map((r) => r && r.tier).filter(Boolean);
  process.stdout.write('\nadvice (retry at this tier vs lift to the next)\n');
  for (let i = 0; i < ladderTiers.length - 1; i++) {
    const t1 = ladderTiers[i];
    const t2 = ladderTiers[i + 1];
    if (!byTier.has(t1) || !byTier.has(t2)) continue; // pair not fully dispatched among doers
    const m1 = byTier.get(t1);
    const m2 = byTier.get(t2);
    if (m1.greens < MIN_GREENS || m2.greens < MIN_GREENS) {
      // UNDECIDED: exact wording when BOTH adjacent tiers lack MIN_GREENS greens —
      // the spec's template has a single "<T or T+1>" slot; here every tier that
      // falls short is listed, joined with '; '.
      const short = [];
      if (m1.greens < MIN_GREENS) short.push(`${t1}: ${m1.greens} green(s) — need ${MIN_GREENS}`);
      if (m2.greens < MIN_GREENS) short.push(`${t2}: ${m2.greens} green(s) — need ${MIN_GREENS}`);
      process.stdout.write(`  ${t1}→${t2}: insufficient data (${short.join('; ')}) — advice withheld\n`);
      continue;
    }
    const d1 = derived.get(t1);
    const d2 = derived.get(t2);
    const retryCost = d1.perDisp.low;
    const liftCost = d2.perGreen.low;
    const x = retryCost.toFixed(4);
    const y = liftCost.toFixed(4);
    if (retryCost < liftCost) {
      process.stdout.write(`  ${t1}→${t2}: retry at ${t1} ($${x}/try) < one green at ${t2} ($${y}) → RETRY at ${t1} first\n`);
    } else {
      process.stdout.write(`  ${t1}→${t2}: retry at ${t1} ($${x}/try) >= one green at ${t2} ($${y}) → LIFT to ${t2}\n`);
    }
  }
}

// --- Run ledger (hone loop, phase 1) -----------------------------------------

function runsPath(args) {
  if (args.runs) return path.resolve(args.runs);
  if (process.env.WARBOSS_RUNS) return path.resolve(process.env.WARBOSS_RUNS);
  return path.resolve(path.dirname(ledgerPath(args)), 'runs.jsonl');
}

const RUN_OUTCOMES = new Set(['green', 'red', 'abandoned']);

function parsePayload(raw, what) {
  if (!raw) die(`${what} needs a JSON payload`);
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch (e) {
    die(`payload is not valid JSON: ${e.message}`);
  }
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) die('payload must be a JSON object');
  return rec;
}

// Runs in start order; an end event closes the run with the matching run_id.
function loadRuns(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const runs = [];
  const byId = new Map();
  for (const l of text.split(/\r?\n/)) {
    if (!l.trim()) continue;
    let e;
    try {
      e = JSON.parse(l);
    } catch {
      continue;
    }
    if (!e || typeof e !== 'object') continue;
    if (e.event === 'start' && typeof e.run_id === 'string') {
      const run = {
        run_id: e.run_id,
        task: e.task,
        plugin_version: e.plugin_version,
        skill_hash: e.skill_hash,
        started: e.ts,
        ended: null,
        outcome: null,
        defects: [],
      };
      runs.push(run);
      byId.set(e.run_id, run);
    } else if (e.event === 'end') {
      const run = byId.get(e.run_id);
      if (!run) continue;
      run.ended = e.ts;
      run.outcome = e.outcome;
      if (e.escalations !== undefined) run.escalations = e.escalations;
      if (e.note !== undefined) run.note = e.note;
    } else if (e.event === 'defect') {
      const run = byId.get(e.run_id);
      if (!run) continue;
      run.defects.push({ ts: e.ts, what: e.what });
    }
  }
  return runs;
}

const openRunOf = (runs) => runs.find((r) => r.ended === null) || null;

function cmdRunStart(args) {
  const rec = parsePayload(args._[2], 'run start');
  if (typeof rec.task !== 'string' || rec.task.length === 0) die('payload.task (non-empty string) is required');

  const file = runsPath(args);
  const open = openRunOf(loadRuns(file));
  if (open) die(`run ${open.run_id} is still open — end it first: node ledger.mjs run end '{"outcome":"..."}'`);

  const stamp = versionStamp(args.pluginRoot ? path.resolve(args.pluginRoot) : DEFAULT_PLUGIN_ROOT);
  if (stamp.plugin_version === null) die('cannot stamp run: .claude-plugin/plugin.json unreadable or has no version');
  if (stamp.skill_hash === null) die('cannot stamp run: skills/delegate/SKILL.md unreadable');

  const now = new Date();
  const iso = now.toISOString();
  const compact = iso.replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const runId = `run-${compact}-${crypto.randomBytes(2).toString('hex')}`;
  const line = {
    event: 'start',
    run_id: runId,
    ts: iso,
    task: rec.task,
    plugin_version: stamp.plugin_version,
    skill_hash: stamp.skill_hash,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  process.stdout.write(`run started: ${runId} (${rec.task}, skill ${stamp.skill_hash})\n`);
}

function cmdRunEnd(args) {
  const rec = parsePayload(args._[2], 'run end');
  if (!RUN_OUTCOMES.has(rec.outcome)) die(`payload.outcome must be one of: ${[...RUN_OUTCOMES].join(', ')}`);
  if (rec.escalations !== undefined && !(Number.isInteger(rec.escalations) && rec.escalations >= 0)) {
    die('payload.escalations must be a non-negative integer');
  }
  if (rec.note !== undefined && typeof rec.note !== 'string') die('payload.note must be a string');

  const file = runsPath(args);
  const open = openRunOf(loadRuns(file));
  if (!open) die('no open run to end');

  const line = {
    event: 'end',
    run_id: open.run_id,
    ts: new Date().toISOString(),
    outcome: rec.outcome,
    ...(rec.escalations !== undefined ? { escalations: rec.escalations } : {}),
    ...(rec.note !== undefined ? { note: rec.note } : {}),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  process.stdout.write(`run ended: ${open.run_id} ${rec.outcome}\n`);
}

// Owner-reported escape: only a closed green run can have one. `latest` = newest green by end time.
function cmdRunDefect(args) {
  const rec = parsePayload(args._[2], 'run defect');
  if (typeof rec.what !== 'string' || rec.what.length === 0) die('payload.what (non-empty string) is required');
  if (typeof rec.run_id !== 'string' || rec.run_id.length === 0) die('payload.run_id (non-empty string) is required');

  const file = runsPath(args);
  const runs = loadRuns(file);
  let run;
  if (rec.run_id === 'latest') {
    const greens = runs.filter((r) => r.outcome === 'green');
    if (greens.length === 0) die('no green run to attach a defect to');
    run = greens.reduce((a, b) => (b.ended > a.ended ? b : a));
  } else {
    run = runs.find((r) => r.run_id === rec.run_id);
    if (!run) die(`no run with id ${rec.run_id}`);
  }
  if (run.ended === null || run.outcome !== 'green') {
    die('only a closed green run can have an escaped defect');
  }

  const line = {
    event: 'defect',
    run_id: run.run_id,
    ts: new Date().toISOString(),
    what: rec.what,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  process.stdout.write(`defect logged: ${run.run_id} (${run.task})\n`);
}

function cmdRunStatus(args) {
  const open = openRunOf(loadRuns(runsPath(args)));
  if (open) process.stdout.write(`open run: ${open.run_id} (${open.task}) since ${open.started}\n`);
  else process.stdout.write('no open run\n');
}

const usd0 = () => ({ low: 0, high: 0 });
const usdAdd = (a, b) => ({ low: a.low + b.low, high: a.high + b.high });
const usdSub = (a, b) => ({ low: a.low - b.low, high: a.high - b.high });
const usdOf = (rows, tiers) => rows.reduce((s, r) => usdAdd(s, rowUsd(r, tiers)), usd0());

// Raw (non-deduped) ledger rows: orchestrator snapshots need every one.
function loadRawRows(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const l of text.split(/\r?\n/)) {
    if (!l.trim()) continue;
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    if (typeof r.model === 'string' && r.model.startsWith('<')) continue;
    rows.push(r);
  }
  return rows;
}

const tsOf = (r) => String(r.ts || '');

// D6: orchestrator cost of a run = per (agent_id, model) snapshot delta, or null while pending.
function orchestratorUsd(run, snaps, tiers) {
  if (run.ended === null) return null;
  const keys = new Set();
  for (const r of snaps) if (tsOf(r) >= run.started) keys.add(`${r.agent_id}::${r.model}`);
  if (keys.size === 0) return null;
  let sum = usd0();
  for (const key of keys) {
    const mine = snaps.filter((r) => `${r.agent_id}::${r.model}` === key);
    const end = mine.find((r) => tsOf(r) >= run.ended);
    if (!end) return null;
    const before = mine.filter((r) => tsOf(r) < run.started);
    const base = before.length > 0 ? rowUsd(before[before.length - 1], tiers) : usd0();
    sum = usdAdd(sum, usdSub(rowUsd(end, tiers), base));
  }
  return sum;
}

// One repo's runs with attribution. files = absolute { runs, ledger, verdicts }.
function repoBoard(files, tiers) {
  const runs = loadRuns(files.runs);
  const verdicts = loadVerdicts(files.verdicts);
  let text = '';
  try {
    text = fs.readFileSync(files.ledger, 'utf8');
  } catch {
    /* missing ledger is not an error here */
  }
  const dedup = parseLedgerText(text).rows;
  const snaps = loadRawRows(files.ledger)
    .filter((r) => roleOf(r) === 'orchestrator')
    .map((r, i) => [r, i])
    .sort((a, b) => (tsOf(a[0]) < tsOf(b[0]) ? -1 : tsOf(a[0]) > tsOf(b[0]) ? 1 : a[1] - b[1]))
    .map((p) => p[0]);

  const inWindow = (run, r) => tsOf(r) >= run.started && (run.ended === null || tsOf(r) <= run.ended);

  const out = runs.map((run) => {
    const win = dedup.filter((r) => inWindow(run, r));
    const doers = win.filter((r) => roleOf(r) === 'doer');
    let green = 0, red = 0;
    const causes = {};
    // First-try = round-1 verdicts only; a verdict without a numeric round counts in neither.
    let ftGreen = 0, ftJudged = 0;
    for (const r of doers) {
      const v = verdicts.get(r.agent_id);
      if (!v) continue;
      if (v.verdict === 'green') green += 1;
      else if (v.verdict === 'red') {
        red += 1;
        if (v.cause) causes[v.cause] = (causes[v.cause] || 0) + 1;
      }
      if (v.round === 1 && (v.verdict === 'green' || v.verdict === 'red')) {
        ftJudged += 1;
        if (v.verdict === 'green') ftGreen += 1;
      }
    }
    const doerUsd = usdOf(doers, tiers);
    const ops = usdOf(win.filter((r) => roleOf(r) === 'runner' || roleOf(r) === 'other'), tiers);
    const orch = orchestratorUsd(run, snaps, tiers);
    const total = orch === null ? null : usdAdd(usdAdd(doerUsd, ops), orch);
    const pick = (m) => (m === null ? null : { low: m.low, high: m.high });
    return {
      run_id: run.run_id,
      task: run.task,
      plugin_version: run.plugin_version,
      skill_hash: run.skill_hash,
      started: run.started,
      ended: run.ended,
      outcome: run.outcome,
      ...(run.escalations !== undefined ? { escalations: run.escalations } : {}),
      ...(run.note !== undefined ? { note: run.note } : {}),
      doer: { dispatches: doers.length, green, red, causes, first_try: { green: ftGreen, judged: ftJudged } },
      defects: run.defects,
      usd: { doer: pick(doerUsd), ops: pick(ops), orchestrator: pick(orch), total: pick(total) },
    };
  });

  const outside = dedup
    .filter((r) => roleOf(r) !== 'orchestrator' && !runs.some((run) => inWindow(run, r)))
    .map(tsOf);

  return { runs: out, outside };
}

// Rows count as unattributed only from the board's earliest run on (cutoff is board-wide).
function unattributedSince(runs, outside) {
  if (runs.length === 0) return 0;
  const cutoff = runs.reduce((m, r) => (String(r.started) < m ? String(r.started) : m), String(runs[0].started));
  return outside.filter((ts) => ts >= cutoff).length;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

// Per skill_hash aggregate over already-built run rows. Quality/time/efficiency
// figures are over CLOSED runs only.
function byVersion(runs) {
  const groups = new Map();
  for (const r of runs) {
    if (!groups.has(r.skill_hash)) groups.set(r.skill_hash, []);
    groups.get(r.skill_hash).push(r);
  }
  return [...groups.entries()].map(([skill_hash, rs]) => {
    const closed = rs.filter((r) => r.ended !== null);
    const greens = closed.filter((r) => r.outcome === 'green').length;
    const cleanGreens = closed.filter((r) => r.outcome === 'green' && r.defects.length === 0).length;
    const ftGreen = closed.reduce((s, r) => s + r.doer.first_try.green, 0);
    const ftJudged = closed.reduce((s, r) => s + r.doer.first_try.judged, 0);
    const defects = closed.reduce((s, r) => s + r.defects.length, 0);
    const escs = closed.filter((r) => r.escalations !== undefined).map((r) => r.escalations);
    const minutes = closed.map((r) => (Date.parse(r.ended) - Date.parse(r.started)) / 60000);
    const priced = closed.filter((r) => r.usd.total !== null);
    const usd_per_run = priced.length === 0
      ? null
      : {
        low: priced.reduce((s, r) => s + r.usd.total.low, 0) / priced.length,
        high: priced.reduce((s, r) => s + r.usd.total.high, 0) / priced.length,
      };
    const part = (k) => ({
      low: mean(priced.map((r) => r.usd[k].low)),
      high: mean(priced.map((r) => r.usd[k].high)),
    });
    return {
      skill_hash,
      plugin_version: rs[rs.length - 1].plugin_version,
      runs: rs.length,
      closed: closed.length,
      green: greens,
      green_rate: closed.length === 0 ? null : greens / closed.length,
      clean_green_rate: closed.length === 0 ? null : cleanGreens / closed.length,
      first_try_rate: ftJudged === 0 ? null : ftGreen / ftJudged,
      defects,
      escalations_per_run: escs.length === 0 ? null : mean(escs),
      median_minutes: closed.length === 0 ? null : median(minutes),
      usd_per_run,
      usd_split: usd_per_run === null
        ? null
        : { orchestrator: part('orchestrator'), doer: part('doer'), ops: part('ops') },
    };
  });
}

function buildBoard(args) {
  const tiers = loadTiers(args);
  if (args.root === undefined) {
    const { runs, outside } = repoBoard(
      { runs: runsPath(args), ledger: ledgerPath(args), verdicts: verdictsPath(args) },
      tiers
    );
    return { runs, by_version: byVersion(runs), unattributed_rows: unattributedSince(runs, outside) };
  }

  // Under --root, WARBOSS_* overrides are ignored: each repo reads its own .warboss-horde/ files.
  const root = path.resolve(args.root);
  const merged = [];
  const outside = [];
  for (const entry of discoverHordes(root)) {
    const board = repoBoard(
      {
        runs: path.join(entry.hordeDir, 'runs.jsonl'),
        ledger: path.join(entry.hordeDir, 'ledger.jsonl'),
        verdicts: path.join(entry.hordeDir, 'verdicts.jsonl'),
      },
      tiers
    );
    for (const r of board.runs) {
      const { run_id, ...rest } = r;
      merged.push({ run_id, project: entry.project, ...rest });
    }
    for (const ts of board.outside) outside.push(ts);
  }
  merged.sort((a, b) => (a.started < b.started ? -1 : a.started > b.started ? 1 : 0));
  return { runs: merged, by_version: byVersion(merged), unattributed_rows: unattributedSince(merged, outside) };
}

function cmdRuns(args) {
  const board = buildBoard(args);
  if (args.json) {
    process.stdout.write(JSON.stringify(board, null, 2) + '\n');
    return;
  }
  const w = (s) => process.stdout.write(s);
  if (board.runs.length === 0) {
    w('no runs recorded\n');
    return;
  }
  const money = (m) => (m === null ? 'pending' : fmtUsd({ ...m, unpriced: 0 }));
  const usd = (m) => (m === null ? 'n/a' : fmtUsd({ ...m, unpriced: 0 }));
  const pct = (v) => (v === null ? 'n/a' : `${(100 * v).toFixed(0)}%`);
  const oneDp = (v, suffix = '') => (v === null ? 'n/a' : `${v.toFixed(1)}${suffix}`);
  for (const r of board.runs) {
    const mins = r.ended === null ? '' : ` ${((Date.parse(r.ended) - Date.parse(r.started)) / 60000).toFixed(1)}min`;
    const where = r.project === undefined ? '' : `[${r.project}]  `;
    const defectTag = r.defects.length === 0 ? '' : `  ${r.defects.length} defect${r.defects.length === 1 ? '' : 's'}`;
    w(
      `${r.run_id}  ${where}${r.task}  ${String(r.skill_hash).slice(0, 8)}  ${r.outcome || 'open'}${mins}  ` +
      `${r.doer.dispatches} disp  ${r.doer.green}/${r.doer.red} g/r  ${money(r.usd.total)}${defectTag}\n`
    );
  }
  w('\nby skill version\n');
  for (const v of board.by_version) {
    w(`  ${v.skill_hash}  v${v.plugin_version}  runs ${v.runs}  closed ${v.closed}\n`);
    w(
      `    quality     green ${pct(v.green_rate)}  clean green ${pct(v.clean_green_rate)}  ` +
      `first-try ${pct(v.first_try_rate)}  defects ${v.defects}\n`
    );
    w(`    your time   questions/run ${oneDp(v.escalations_per_run)}  median ${oneDp(v.median_minutes, 'min')}\n`);
    const split = v.usd_split === null
      ? ''
      : ` (orchestrator ${usd(v.usd_split.orchestrator)}, doers ${usd(v.usd_split.doer)}, ` +
        `runner+other ${usd(v.usd_split.ops)})`;
    w(`    efficiency  $/run ${usd(v.usd_per_run)}${split}\n`);
  }
  w(`\nunattributed rows since the first run: ${board.unattributed_rows}\n`);
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
checkRoot(args, cmd);
if (cmd === 'add') cmdAdd(args);
else if (cmd === 'annotate') cmdAnnotate(args);
else if (cmd === 'summary') cmdSummary(args);
else if (cmd === 'advise') cmdAdvise(args);
else if (cmd === 'run') {
  const sub = args._[1];
  if (sub === 'start') cmdRunStart(args);
  else if (sub === 'end') cmdRunEnd(args);
  else if (sub === 'status') cmdRunStatus(args);
  else if (sub === 'defect') cmdRunDefect(args);
  else die('usage: node ledger.mjs run <start|end|status|defect> [\'<json>\']');
} else if (cmd === 'runs') cmdRuns(args);
else die('usage: node ledger.mjs <add|annotate|summary|advise|run|runs> [--file <path>] [--verdicts <path>] [--tiers <path>] [--runs <path>] [--plugin-root <dir>] [--root <dir>] [--json]');
