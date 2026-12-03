#!/usr/bin/env node
// warboss-horde ledger dashboard.
//
// `ledger.mjs summary` is the terminal board for ONE ledger. This is its
// display sibling: it DISCOVERS every `.warboss-horde/ledger.jsonl` under a
// root (the repo's own run, plus each delegated-project), AGGREGATES them, and
// emits ONE self-contained HTML file — inline CSS + inline SVG, zero deps, no
// server, opens straight in a browser and works offline. Same ethos as the
// ledger: crash-safe jsonl in, a frozen artifact out.
//
// Usage:
//   node dashboard.mjs                       discover under cwd, HTML → stdout
//   node dashboard.mjs > board.html          write the artifact
//   node dashboard.mjs --root <dir>          search a different tree
//   node dashboard.mjs --out board.html      write to a file instead of stdout
//   node dashboard.mjs --file <ledger.jsonl> a single explicit ledger (no walk)
//   node dashboard.mjs --tiers <tiers.json>  prices + ladder (default ../tiers.json)
//   node dashboard.mjs --json                aggregate as JSON instead of HTML
//
// The dashboard prices every row at read time from tiers.json via cost-core;
// the stored `est_usd` is not read. tiers.json also maps a model → tier when a
// row predates the `tier` field.

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { rowUsd, roleOf, tierOf, parseLedgerText, sumUsd, fmtUsd } from './cost-core.mjs';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--file') out.file = argv[++i];
    else if (a === '--tiers') out.tiers = argv[++i];
    else if (a === '--json') out.json = true;
    else out._.push(a);
  }
  return out;
}

function die(msg) {
  process.stderr.write(`dashboard: ${msg}\n`);
  process.exit(1);
}

// --- discovery --------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'worktrees']);

// Walk `root` for every `.warboss-horde/ledger.jsonl`. Each hit is one project,
// named by the directory that owns the `.warboss-horde` folder (root → '.').
function discoverLedgers(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.name === '.warboss-horde') {
        const ledger = path.join(full, 'ledger.jsonl');
        if (fs.existsSync(ledger)) {
          const projDir = dir;
          const rel = path.relative(root, projDir) || '.';
          found.push({
            project: rel.split(path.sep).join('/'),
            dir: projDir,
            ledgerFile: ledger,
            verdictsFile: path.join(full, 'verdicts.jsonl'),
          });
        }
        continue; // don't descend into .warboss-horde
      }
      walk(full);
    }
  };
  walk(root);
  return found.sort((a, b) => (a.project === '.' ? -1 : b.project === '.' ? 1 : a.project.localeCompare(b.project)));
}

// --- parsing ----------------------------------------------------------------

// Same dedup rule as ledger.mjs summary: a SubagentStop hook can fire more than
// once for one dispatch, each line re-summing a growing transcript. Keep the
// LAST line per (agent_id, model). Manual `add` rows (no agent_id) never merge.
function parseLedger(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { rows: [], malformed: 0 };
  }
  return parseLedgerText(text);
}

// Raw parse — no dedup, no fallback. Used only for the orchestrator "replay
// burn" chart, where (unlike everywhere else) the cumulative-snapshot sequence
// per (agent_id, model) IS the series and must not be collapsed to last-row.
function parseLedgerRaw(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter((r) => r && !(typeof r.model === 'string' && r.model.startsWith('<')));
}

// Last verdict per agent_id (later annotate wins).
function loadVerdicts(file) {
  const byId = new Map();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return byId; }
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l); if (r && r.agent_id) byId.set(r.agent_id, r); } catch { /* skip */ }
  }
  return byId;
}

function loadTiers(args) {
  const tiersPath = args.tiers ? path.resolve(args.tiers) : path.resolve(__dirname, '..', 'tiers.json');
  try {
    return JSON.parse(fs.readFileSync(tiersPath, 'utf8'));
  } catch { return {}; }
}

// --- aggregation ------------------------------------------------------------

function aggregate(projects, tiers) {
  const ladder = Array.isArray(tiers && tiers.ladder) ? tiers.ladder : [];

  const totals = { dispatches: 0, doerDispatches: 0, tokens: 0 };
  const roles = { orchestrator: 0, doer: 0, runner: 0, other: 0 };
  let malformed = 0;
  const allRows = [], orchRows = [], nonOrchRows = [];
  const modelRows = new Map();   // model -> rows
  const tierRows = new Map();    // tier  -> doer rows
  const taskRows = new Map();    // task  -> {rows, green, red} (doer rows only)
  const verdict = { annotated: 0, green: 0, red: 0, causes: new Map() };
  const series = [];           // {ts, usd, decide:bool} sorted later
  const perProject = [];
  const orchBySession = new Map(); // `${agent_id}::${model}` -> [{ts, cache_read}] (NOT deduped)

  for (const p of projects) {
    const parsed = parseLedger(p.ledgerFile);
    const rows = parsed.rows;
    malformed += parsed.malformed;
    const verdicts = loadVerdicts(p.verdictsFile);

    for (const r of parseLedgerRaw(p.ledgerFile)) {
      if (roleOf(r) !== 'orchestrator' || !r.agent_id) continue;
      const key = `${r.agent_id}::${r.model}`;
      const arr = orchBySession.get(key) || [];
      arr.push({ ts: r.ts, cache_read: typeof r.cache_read === 'number' ? r.cache_read : 0 });
      orchBySession.set(key, arr);
    }
    let pTok = 0, pGreen = 0, pRed = 0;

    for (const r of rows) {
      const tok = r.tokens || 0;
      const role = roleOf(r);
      const orch = role === 'orchestrator';

      roles[role] += 1;
      totals.dispatches += 1;
      totals.tokens += tok;
      pTok += tok;
      allRows.push(r);

      const mr = modelRows.get(r.model) || { dispatches: 0, tokens: 0, rows: [] };
      mr.dispatches += 1; mr.tokens += tok; mr.rows.push(r);
      modelRows.set(r.model, mr);

      if (r.ts) series.push({ ts: r.ts, usd: rowUsd(r, tiers).low ?? 0, decide: orch });

      if (orch) {
        orchRows.push(r);
      } else {
        nonOrchRows.push(r);
      }

      if (role === 'doer') {
        totals.doerDispatches += 1;

        const t = tierOf(r, ladder);
        const tm = tierRows.get(t) || { dispatches: 0, rows: [] };
        tm.dispatches += 1; tm.rows.push(r);
        tierRows.set(t, tm);

        const taskKey = r.task || r.slice || '(untitled)';
        const tk = taskRows.get(taskKey) || { dispatches: 0, tokens: 0, rows: [], green: 0, red: 0 };
        tk.dispatches += 1; tk.tokens += tok; tk.rows.push(r);

        const v = verdicts.get(r.agent_id);
        if (v && v.verdict) {
          verdict.annotated += 1;
          if (v.verdict === 'green') { verdict.green += 1; tk.green += 1; pGreen += 1; }
          else {
            verdict.red += 1; tk.red += 1; pRed += 1;
            const c = v.cause || 'unspecified';
            verdict.causes.set(c, (verdict.causes.get(c) || 0) + 1);
          }
        }
        taskRows.set(taskKey, tk);
      }
    }

    perProject.push({
      project: p.project, dispatches: rows.length, tokens: pTok, usd: sumUsd(rows, tiers),
      green: pGreen, red: pRed,
    });
  }

  const byModel = new Map([...modelRows].map(([m, v]) => [m, { dispatches: v.dispatches, tokens: v.tokens, usd: sumUsd(v.rows, tiers) }]));
  const doerTiers = new Map([...tierRows].map(([t, v]) => [t, { dispatches: v.dispatches, usd: sumUsd(v.rows, tiers) }]));
  const tasks = new Map([...taskRows].map(([t, v]) => [t, { dispatches: v.dispatches, tokens: v.tokens, usd: sumUsd(v.rows, tiers), green: v.green, red: v.red }]));
  const spend = sumUsd(allRows, tiers);
  const decide = sumUsd(orchRows, tiers);
  const doSum = sumUsd(nonOrchRows, tiers);

  series.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

  // One point-array per orchestrator session, sorted ascending by ts. Not
  // filtered by length here — burnChart/burnLegend decide what to skip.
  const orchestratorSessions = [...orchBySession.values()]
    .map((pts) => pts.slice().sort((a, b) => String(a.ts).localeCompare(String(b.ts))));

  return {
    totals, rows: totals.dispatches, malformed, roles, spend, decide, do: doSum,
    byModel, doerTiers, tasks, verdict, series, perProject, orchestratorSessions,
  };
}

// --- rendering --------------------------------------------------------------

const TIER_COLOR = { LOW: '#3fb950', MID: '#d29922', HIGH: '#a371f7', untiered: '#6e7681' };
const tierColor = (t) => TIER_COLOR[t] || '#6e7681';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const usd = (v, known = true) => (known ? '' : '~') + '$' + Number(v).toFixed(4);
const num = (n) => Number(n).toLocaleString('en-US');

// Donut from [{label, value, color}]. Pure SVG, stroke-dasharray segments.
function donut(segments, { size = 160, stroke = 26 } = {}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const cx = size / 2;
  let offset = 0;
  const arcs = segments.filter((s) => s.value > 0).map((s) => {
    const frac = total > 0 ? s.value / total : 0;
    const dash = `${(frac * c).toFixed(3)} ${(c - frac * c).toFixed(3)}`;
    const el = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${s.color}" stroke-width="${stroke}" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset * c).toFixed(3)}" transform="rotate(-90 ${cx} ${cx})"><title>${esc(s.label)}: ${(frac * 100).toFixed(0)}%</title></circle>`;
    offset += frac;
    return el;
  }).join('');
  const ring = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="#21262d" stroke-width="${stroke}"/>`;
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img">${ring}${arcs}</svg>`;
}

// Cumulative-cost area chart over time. One series = every costed dispatch,
// summed in ts order. Decide vs do are drawn as two stacked cumulative areas.
function costChart(series, { w = 720, h = 200, pad = 28 } = {}) {
  const pts = series.filter((p) => p.usd > 0 && !Number.isNaN(new Date(p.ts).getTime()));
  if (pts.length < 2) return '<p class="muted">Not enough costed dispatches yet to chart over time.</p>';
  let cumDo = 0, cumAll = 0;
  const t0 = new Date(pts[0].ts).getTime();
  const t1 = new Date(pts[pts.length - 1].ts).getTime();
  const span = Math.max(1, t1 - t0);
  const total = pts.reduce((s, p) => s + p.usd, 0);
  const x = (ts) => pad + ((new Date(ts).getTime() - t0) / span) * (w - 2 * pad);
  const y = (v) => h - pad - (v / Math.max(total, 1e-9)) * (h - 2 * pad);

  const allPath = [], doPath = [];
  for (const p of pts) {
    cumAll += p.usd;
    if (!p.decide) cumDo += p.usd;
    allPath.push([x(p.ts), y(cumAll)]);
    doPath.push([x(p.ts), y(cumDo)]);
  }
  const toLine = (a) => a.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const toArea = (a) => toLine(a) + ` L${a[a.length - 1][0].toFixed(1)} ${(h - pad).toFixed(1)} L${a[0][0].toFixed(1)} ${(h - pad).toFixed(1)} Z`;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = (h - pad - f * (h - 2 * pad)).toFixed(1);
    return `<line x1="${pad}" y1="${yy}" x2="${w - pad}" y2="${yy}" stroke="#21262d"/><text x="4" y="${(+yy + 3).toFixed(1)}" class="ax">${usd(f * total)}</text>`;
  }).join('');
  const d0 = new Date(t0).toISOString().slice(0, 10);
  const d1 = new Date(t1).toISOString().slice(0, 10);
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img">
    ${grid}
    <path d="${toArea(allPath)}" fill="#388bfd22" stroke="none"/>
    <path d="${toLine(allPath)}" fill="none" stroke="#58a6ff" stroke-width="2"/>
    <path d="${toArea(doPath)}" fill="#3fb95022" stroke="none"/>
    <path d="${toLine(doPath)}" fill="none" stroke="#3fb950" stroke-width="2"/>
    <text x="${pad}" y="${h - 8}" class="ax">${d0}</text>
    <text x="${w - pad}" y="${h - 8}" class="ax" text-anchor="end">${d1}</text>
  </svg>`;
}

// Replay burn — one polyline per orchestrator session, cumulative `cache_read`
// (the Stop-meter snapshot, NOT deduped — see aggregate()'s orchBySession
// note) against snapshot index (turn number within the session).
function burnChart(sessions, { w = 720, h = 200, pad = 28 } = {}) {
  const series = sessions.filter((pts) => pts.length >= 2);
  if (series.length === 0) return '<p class="muted">No orchestrator snapshots yet — run with the Stop meter wired.</p>';

  const maxLen = Math.max(...series.map((pts) => pts.length));
  const maxY = Math.max(1, ...series.map((pts) => Math.max(...pts.map((p) => p.cache_read))));
  const x = (i) => pad + (maxLen > 1 ? (i / (maxLen - 1)) * (w - 2 * pad) : 0);
  const y = (v) => h - pad - (v / maxY) * (h - 2 * pad);

  const colors = ['#58a6ff', '#3fb950', '#d29922', '#a371f7', '#f85149'];
  const lines = series.map((pts, si) => {
    const points = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.cache_read).toFixed(1)}`).join(' ');
    return `<polyline points="${points}" fill="none" stroke="${colors[si % colors.length]}" stroke-width="2"/>`;
  }).join('');

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = (h - pad - f * (h - 2 * pad)).toFixed(1);
    return `<line x1="${pad}" y1="${yy}" x2="${w - pad}" y2="${yy}" stroke="#21262d"/><text x="4" y="${(+yy + 3).toFixed(1)}" class="ax">${num(Math.round(f * maxY))}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img">
    ${grid}
    ${lines}
    <text x="${pad}" y="${h - 8}" class="ax">turn 0</text>
    <text x="${w - pad}" y="${h - 8}" class="ax" text-anchor="end">turn ${maxLen - 1}</text>
  </svg>`;
}

// One-line recap under burnChart: the latest session's (most recent last-ts)
// last snapshot value and its average per-turn burn (delta between
// consecutive snapshots; first delta = the first snapshot's value itself).
function burnLegend(sessions) {
  const series = sessions.filter((pts) => pts.length >= 2);
  if (series.length === 0) return '';
  const latest = series.reduce((a, b) => (String(a[a.length - 1].ts) >= String(b[b.length - 1].ts) ? a : b));
  const last = latest[latest.length - 1].cache_read;
  const deltas = latest.map((p, i) => (i === 0 ? p.cache_read : p.cache_read - latest[i - 1].cache_read));
  const avgDelta = deltas.reduce((s, d) => s + d, 0) / deltas.length;
  return `<div class="sub">latest session: ${num(last)} cache_read tokens · avg burn/turn ${num(Math.round(avgDelta))}</div>`;
}

// Horizontal bar list from [{label, value, sub, color}].
function bars(items, { max } = {}) {
  const top = max || Math.max(1, ...items.map((i) => i.value));
  return `<div class="bars">` + items.map((i) => `
    <div class="bar-row">
      <div class="bar-label">${esc(i.label)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${((100 * i.value) / top).toFixed(1)}%;background:${i.color || '#58a6ff'}"></div></div>
      <div class="bar-val">${esc(i.sub != null ? i.sub : i.value)}</div>
    </div>`).join('') + `</div>`;
}

function render(agg, meta) {
  const { totals, byModel, doerTiers: byTier, tasks: byTask, verdict, series, perProject, orchestratorSessions, spend, decide } = agg;
  const doS = agg.do;
  let decideDo;
  if (agg.roles.orchestrator === 0) decideDo = 'n/a';
  else if (decide.unpriced + doS.unpriced > 0) decideDo = 'withheld';
  else if (doS.high <= 0 || doS.low <= 0) decideDo = 'n/a';
  else {
    const lo = (decide.low / doS.high).toFixed(2);
    const hi = (decide.high / doS.low).toFixed(2);
    decideDo = lo === hi ? `${lo} : 1` : `${lo}–${hi} : 1`;
  }
  const triesPerGreen = verdict.green > 0 ? (verdict.annotated / verdict.green).toFixed(2) : 'n/a';
  const lowShare = totals.doerDispatches > 0
    ? ((100 * (byTier.get('LOW')?.dispatches || 0)) / totals.doerDispatches).toFixed(0) + '%'
    : 'n/a';

  const tierSegs = ['LOW', 'MID', 'HIGH', 'untiered']
    .filter((t) => byTier.has(t))
    .map((t) => ({ label: t, value: byTier.get(t).dispatches, color: tierColor(t) }));

  const modelRows = [...byModel.entries()].sort((a, b) => b[1].usd.high - a[1].usd.high);
  const taskRows = [...byTask.entries()].sort((a, b) => b[1].usd.high - a[1].usd.high);
  const causeBars = [...verdict.causes.entries()].sort((a, b) => b[1] - a[1])
    .map(([c, n]) => ({ label: c, value: n, sub: n, color: '#f85149' }));

  const card = (title, body, extra = '') => `<section class="card"><h2>${esc(title)}${extra}</h2>${body}</section>`;
  const kpi = (label, value, hint = '') => `<div class="kpi"><div class="kpi-v">${esc(value)}</div><div class="kpi-l">${esc(label)}</div>${hint ? `<div class="kpi-h">${esc(hint)}</div>` : ''}</div>`;

  const tierLegend = tierSegs.map((s) => `<span class="lg"><i style="background:${s.color}"></i>${esc(s.label)} ${s.value}</span>`).join('');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>warboss-horde ledger</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;background:#0d1117;color:#c9d1d9;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
  header{padding:24px 28px 8px;border-bottom:1px solid #21262d}
  h1{margin:0;font-size:20px}
  .sub{color:#8b949e;font-size:13px;margin-top:4px}
  main{padding:20px 28px;max-width:1100px;margin:0 auto}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:20px}
  .kpi{background:#161b22;border:1px solid #21262d;border-radius:8px;padding:14px 16px}
  .kpi-v{font-size:22px;font-weight:600;color:#f0f6fc}
  .kpi-l{color:#8b949e;font-size:12px;margin-top:2px}
  .kpi-h{color:#6e7681;font-size:11px;margin-top:4px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
  .card{background:#161b22;border:1px solid #21262d;border-radius:8px;padding:16px 18px;margin-bottom:16px}
  .card h2{margin:0 0 12px;font-size:14px;color:#f0f6fc;font-weight:600}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #21262d}
  th{color:#8b949e;font-weight:500}
  td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}
  .muted{color:#6e7681}
  .donut-wrap{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
  .legend{display:flex;flex-direction:column;gap:6px}
  .lg{display:flex;align-items:center;gap:7px;color:#c9d1d9;font-size:13px}
  .lg i{width:11px;height:11px;border-radius:2px;display:inline-block}
  .ax{fill:#6e7681;font-size:10px}
  .bars{display:flex;flex-direction:column;gap:8px}
  .bar-row{display:grid;grid-template-columns:90px 1fr 40px;align-items:center;gap:10px}
  .bar-label{font-size:12px;color:#c9d1d9}
  .bar-track{background:#21262d;border-radius:4px;height:14px;overflow:hidden}
  .bar-fill{height:100%;border-radius:4px}
  .bar-val{text-align:right;font-size:12px;color:#8b949e;font-variant-numeric:tabular-nums}
  .pill{display:inline-block;padding:1px 7px;border-radius:10px;font-size:11px;font-weight:600}
  .pill.g{background:#23863633;color:#3fb950}.pill.r{background:#da363322;color:#f85149}
  @media(max-width:720px){.grid{grid-template-columns:1fr}}
</style></head>
<body>
<header>
  <h1>warboss-horde ledger</h1>
  <div class="sub">${esc(meta.scope)} · ${num(totals.dispatches)} dispatches across ${perProject.length} project${perProject.length === 1 ? '' : 's'} · generated ${esc(meta.now)}</div>
</header>
<main>
  <div class="kpis">
    ${kpi('total spend', fmtUsd(spend), 'decide + do')}
    ${kpi('decide : do', decideDo, 'orchestrator vs workers')}
    ${kpi('tokens', num(totals.tokens))}
    ${kpi('LOW-share', lowShare, 'cheapest rung, doer band')}
    ${kpi('tries-per-green', triesPerGreen, verdict.annotated ? `${verdict.green}✓ / ${verdict.red}✗ of ${verdict.annotated}` : 'no verdicts yet')}
  </div>

  ${card('cumulative spend over time', `<div class="donut-wrap"></div>${costChart(series)}<div class="sub"><span style="color:#58a6ff">■</span> all spend &nbsp; <span style="color:#3fb950">■</span> do band (workers)</div>`)}

  ${card('replay burn — orchestrator context growth', `${burnChart(orchestratorSessions)}${burnLegend(orchestratorSessions)}`)}

  <div class="grid">
    ${card('tier split — the "do" band', tierSegs.length
      ? `<div class="donut-wrap">${donut(tierSegs)}<div class="legend">${tierLegend}</div></div><div class="sub">LOW-share ${lowShare}${totals.doerDispatches && (byTier.get('LOW')?.dispatches || 0) / totals.doerDispatches < 0.25 ? ' ⚠ ladder under-exploited' : ''}</div>`
      : '<p class="muted">No doer dispatches logged yet.</p>')}

    ${card('verdict board', verdict.annotated
      ? `<div class="kpis" style="margin:0 0 12px">${kpi('green', verdict.green)}${kpi('red', verdict.red)}${kpi('tries/green', triesPerGreen)}</div>${causeBars.length ? `<div class="sub" style="margin-bottom:6px">red causes</div>${bars(causeBars)}` : '<p class="muted">No red causes recorded.</p>'}`
      : '<p class="muted">No verdicts annotated yet. <code>ledger.mjs annotate</code> to record judge truth.</p>')}
  </div>

  ${card('spend by model', `<table><thead><tr><th>model</th><th class="r">dispatches</th><th class="r">tokens</th><th class="r">usd</th></tr></thead><tbody>${
    modelRows.map(([m, v]) => `<tr><td>${esc(m)}</td><td class="r">${num(v.dispatches)}</td><td class="r">${num(v.tokens)}</td><td class="r">${esc(fmtUsd(v.usd))}</td></tr>`).join('')
  }</tbody></table>`)}

  ${card('spend by task — the "do" band', taskRows.length
    ? `<table><thead><tr><th>task / slice</th><th class="r">dispatches</th><th class="r">tokens</th><th class="r">usd</th><th class="r">verdict</th></tr></thead><tbody>${
      taskRows.map(([t, v]) => `<tr><td>${esc(t)}</td><td class="r">${num(v.dispatches)}</td><td class="r">${num(v.tokens)}</td><td class="r">${esc(fmtUsd(v.usd))}</td><td class="r">${v.green ? `<span class="pill g">${v.green}✓</span> ` : ''}${v.red ? `<span class="pill r">${v.red}✗</span>` : ''}${!v.green && !v.red ? '<span class="muted">—</span>' : ''}</td></tr>`).join('')
    }</tbody></table>`
    : '<p class="muted">No tasked doer dispatches yet.</p>')}

  ${card('by project', `<table><thead><tr><th>project</th><th class="r">dispatches</th><th class="r">tokens</th><th class="r">usd</th><th class="r">verdicts</th></tr></thead><tbody>${
    perProject.map((p) => `<tr><td>${esc(p.project)}</td><td class="r">${num(p.dispatches)}</td><td class="r">${num(p.tokens)}</td><td class="r">${esc(fmtUsd(p.usd))}</td><td class="r">${p.green ? `<span class="pill g">${p.green}✓</span> ` : ''}${p.red ? `<span class="pill r">${p.red}✗</span>` : ''}${!p.green && !p.red ? '<span class="muted">—</span>' : ''}</td></tr>`).join('')
  }</tbody></table>`)}

  <p class="muted" style="font-size:12px;margin-top:24px">Costs are estimates priced at read time (usage × tiers.json price); stored <code>est_usd</code> is ignored. Reconcile against <code>/cost</code> for the ground-truth session figure.</p>
</main>
</body></html>`;
}

// --- main -------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2));
const tiers = loadTiers(args);

let projects;
let scope;
if (args.file) {
  const f = path.resolve(args.file);
  if (!fs.existsSync(f)) die(`no ledger at ${f}`);
  projects = [{
    project: '.', dir: path.dirname(path.dirname(f)),
    ledgerFile: f, verdictsFile: path.join(path.dirname(f), 'verdicts.jsonl'),
  }];
  scope = f;
} else {
  const root = path.resolve(args.root || process.cwd());
  projects = discoverLedgers(root);
  if (projects.length === 0) die(`no .warboss-horde/ledger.jsonl found under ${root}`);
  scope = `aggregated under ${root}`;
}

const agg = aggregate(projects, tiers);
let body;
if (args.json) {
  const result = {
    projects: projects.length, rows: agg.rows, malformed: agg.malformed, roles: agg.roles,
    spend: agg.spend, decide: agg.decide, do: agg.do,
    doerTiers: Object.fromEntries(agg.doerTiers), tasks: Object.fromEntries(agg.tasks),
  };
  body = JSON.stringify(result, null, 2);
} else {
  body = render(agg, { scope, now: new Date().toISOString() });
}

if (args.out) {
  const out = path.resolve(args.out);
  fs.writeFileSync(out, body);
  process.stderr.write(`dashboard: wrote ${out} (${projects.length} project${projects.length === 1 ? '' : 's'}, ${agg.rows} dispatches)\n`);
} else {
  process.stdout.write(body);
}
