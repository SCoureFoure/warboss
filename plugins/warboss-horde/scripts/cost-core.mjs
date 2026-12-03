// warboss-horde cost core — prices ledger rows and transcripts at READ time from tiers.json.
import { priceForModel } from './pricing.mjs';

export const CLASS_KEYS = ['input', 'output', 'cache_read', 'cache_creation', 'cache_creation_1h'];
const RATE_KEYS = ['input', 'output', 'cache_read', 'cache_write', 'cache_write_1h'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isNonZero = (b) => !!b && CLASS_KEYS.some((k) => num(b[k]) !== 0);
const UNPRICED = () => ({ low: null, high: null, kind: 'unpriced' });

function ratesOk(rates) {
  return RATE_KEYS.every((f) => typeof rates[f] === 'number' && Number.isFinite(rates[f]));
}

// $ for one bucket of class totals at the given rates; writeMode: 'split' | 'low' | 'high'.
function bucketCost(b, r, writeMode) {
  const create = num(b.cache_creation);
  const w1h = num(b.cache_creation_1h);
  let writes;
  if (writeMode === 'low') writes = create * r.cache_write;
  else if (writeMode === 'high') writes = create * r.cache_write_1h;
  else writes = (create - w1h) * r.cache_write + w1h * r.cache_write_1h;
  return (num(b.input) * r.input + num(b.output) * r.output + num(b.cache_read) * r.cache_read + writes) / 1e6;
}

// Shared by rowUsd and sumTranscript so they cannot disagree.
function priceClasses(tiers, model, row) {
  const price = priceForModel(tiers && tiers.pricing, model);
  if (!price) return UNPRICED();
  const legacy = row.cache_creation_1h === undefined && num(row.cache_creation) > 0;
  const above = row.buckets && row.buckets.above;
  const fast = row.buckets && row.buckets.fast;
  const base = {};
  for (const k of CLASS_KEYS) base[k] = num(row[k]) - num(above && above[k]) - num(fast && fast[k]);

  const parts = [{ b: base, rates: price }];
  if (isNonZero(above)) {
    if (!price.above || typeof price.above !== 'object') return UNPRICED();
    parts.push({ b: above, rates: { ...price, ...price.above } });
  }
  if (isNonZero(fast)) {
    if (typeof price.fast_multiplier !== 'number' || !Number.isFinite(price.fast_multiplier)) return UNPRICED();
    const rates = {};
    for (const f of RATE_KEYS) {
      if (typeof price[f] !== 'number' || !Number.isFinite(price[f])) return UNPRICED();
      rates[f] = price[f] * price.fast_multiplier;
    }
    parts.push({ b: fast, rates });
  }
  let low = 0;
  let high = 0;
  for (const { b, rates } of parts) {
    if (!ratesOk(rates)) return UNPRICED();
    if (legacy) {
      low += bucketCost(b, rates, 'low');
      high += bucketCost(b, rates, 'high');
    } else {
      const c = bucketCost(b, rates, 'split');
      low += c;
      high += c;
    }
  }
  const perReq = tiers && typeof tiers.web_search_usd_per_request === 'number' ? tiers.web_search_usd_per_request : 0;
  const search = num(row.web_search_requests) * perReq;
  return { low: low + search, high: high + search, kind: legacy ? 'approx' : 'exact' };
}

export function rowUsd(row, tiers) {
  if (row && typeof row.input === 'number') return priceClasses(tiers, row.model, row);
  if (row && typeof row.est_usd === 'number') return { low: row.est_usd, high: row.est_usd, kind: 'blended' };
  return UNPRICED();
}

export function roleOf(row) {
  const t = row && row.agent_type;
  if (t === 'warboss-orchestrator') return 'orchestrator';
  if (!t || typeof t !== 'string') return 'doer';
  const name = t.includes(':') ? t.slice(t.indexOf(':') + 1) : t;
  if (name === 'doer') return 'doer';
  if (name === 'runner') return 'runner';
  return 'other';
}

export function tierForModel(ladder, model) {
  if (!Array.isArray(ladder) || !model) return null;
  const m = String(model).toLowerCase();
  const names = (rung) => [rung && rung.model, ...(Array.isArray(rung && rung.match) ? rung.match : [])]
    .map((n) => String(n || '').toLowerCase())
    .filter(Boolean);
  for (const rung of ladder) {
    if (names(rung).some((lm) => m.includes(lm) || lm.includes(m))) return rung.tier || null;
  }
  for (const word of ['haiku', 'sonnet', 'fable', 'opus']) {
    if (!m.includes(word)) continue;
    const rung = ladder.find((r) => names(r).some((lm) => lm.includes(word)));
    if (rung) return rung.tier || null;
  }
  return null;
}

export function tierOf(row, ladder) {
  return row.tier || tierForModel(ladder, row.model) || 'untiered';
}

export function parseLedgerText(text) {
  const parsed = [];
  let malformed = 0;
  for (const ln of String(text).split(/\r?\n/)) {
    if (!ln.trim()) continue;
    let r;
    try {
      r = JSON.parse(ln);
    } catch {
      malformed += 1;
      continue;
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      malformed += 1;
      continue;
    }
    if (typeof r.model === 'string' && r.model.startsWith('<')) continue;
    parsed.push(r);
  }
  const lastIdx = new Map();
  parsed.forEach((r, i) => {
    if (r.agent_id) lastIdx.set(`${r.agent_id}::${r.model}`, i);
  });
  const firstPos = new Map();
  const rows = [];
  for (const r of parsed) {
    if (!r.agent_id) {
      rows.push(r);
      continue;
    }
    const key = `${r.agent_id}::${r.model}`;
    if (firstPos.has(key)) {
      rows[firstPos.get(key)] = parsed[lastIdx.get(key)];
    } else {
      firstPos.set(key, rows.length);
      rows.push(parsed[lastIdx.get(key)]);
    }
  }
  return { rows, malformed };
}

export function sumUsd(rows, tiers) {
  const s = { low: 0, high: 0, n: 0, unpriced: 0, approx: 0, blended: 0 };
  for (const row of rows) {
    const r = rowUsd(row, tiers);
    s.n += 1;
    if (r.kind === 'unpriced') {
      s.unpriced += 1;
      continue;
    }
    if (r.kind === 'approx') s.approx += 1;
    if (r.kind === 'blended') s.blended += 1;
    s.low += r.low;
    s.high += r.high;
  }
  return s;
}

export function fmtUsd(sum, digits = 4) {
  const lo = sum.low.toFixed(digits);
  const hi = sum.high.toFixed(digits);
  let out = lo === hi ? `$${lo}` : `$${lo}–$${hi}`;
  if (sum.unpriced > 0) out += ` (partial: ${sum.unpriced} unpriced)`;
  return out;
}

const zeroClasses = () => ({ input: 0, output: 0, cache_read: 0, cache_creation: 0, cache_creation_1h: 0 });
const addClasses = (a, b) => {
  for (const k of CLASS_KEYS) a[k] += b[k];
};

export function sumTranscript(text, tiers) {
  const byId = new Map();
  for (const ln of String(text).split(/\r?\n/)) {
    if (!ln.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(ln);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    const msg = rec.message || rec;
    if (!msg || msg.role !== 'assistant' || !msg.usage) continue;
    const model = msg.model || 'unknown';
    if (typeof model === 'string' && model.startsWith('<')) continue;
    const key = msg.id || rec.uuid;
    if (key === undefined) continue;
    byId.set(key, { msg, model });
  }

  const out = new Map();
  for (const { msg, model } of byId.values()) {
    const u = msg.usage;
    const cls = {
      input: num(u.input_tokens),
      output: num(u.output_tokens),
      cache_read: num(u.cache_read_input_tokens),
      cache_creation: num(u.cache_creation_input_tokens),
      cache_creation_1h: num(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens),
    };
    const searches = num(u.server_tool_use && u.server_tool_use.web_search_requests);
    const price = priceForModel(tiers && tiers.pricing, model);
    const prompt = cls.input + cls.cache_read + cls.cache_creation;
    let bucket = 'base';
    if (u.speed === 'fast') bucket = 'fast';
    else if (price && price.above && prompt > price.above.prompt_tokens) bucket = 'above';

    let e = out.get(model);
    if (!e) {
      e = { ...zeroClasses(), web_search_requests: 0, usd: 0, _above: null, _fast: null };
      out.set(model, e);
    }
    addClasses(e, cls);
    e.web_search_requests += searches;
    if (bucket !== 'base') {
      const slot = bucket === 'above' ? '_above' : '_fast';
      if (!e[slot]) e[slot] = zeroClasses();
      addClasses(e[slot], cls);
    }
    const msgRow = { ...cls, web_search_requests: searches };
    if (bucket !== 'base') msgRow.buckets = { [bucket]: cls };
    const r = priceClasses(tiers, model, msgRow);
    e.usd = e.usd === null || r.low === null ? null : e.usd + r.low;
  }

  for (const e of out.values()) {
    const buckets = {};
    if (e._above) buckets.above = e._above;
    if (e._fast) buckets.fast = e._fast;
    delete e._above;
    delete e._fast;
    if (Object.keys(buckets).length) e.buckets = buckets;
  }
  return out;
}

export function blendedUsdPerM(tiers, model) {
  const id = (tiers && tiers.blend && tiers.blend.aliases && tiers.blend.aliases[model]) ?? model;
  const price = priceForModel(tiers && tiers.pricing, id);
  const mix = tiers && tiers.blend && tiers.blend.mix;
  if (!mix || !price) return null;
  let sum = 0;
  for (const k of ['input', 'output', 'cache_read', 'cache_write']) sum += num(mix[k]) * num(price[k]);
  return sum;
}
