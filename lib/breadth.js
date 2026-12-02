// Market breadth from TraderMonty's free public data (no key, no account).
// Data: https://tradermonty.github.io/market-breadth-analysis/ (S&P 500 breadth, updated daily).
// Idea and data source from market-breadth-analyzer in tradermonty/claude-trading-skills (MIT, Copyright (c) 2026 TraderMonty).
// We show facts from the file and do not use their 0-100 score. Cached once a day. A failed fetch returns
// the last cached copy, or an "unavailable" result: it never throws, so the brief and the risk panel keep working.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.js';
import { parseYMD, round } from './risk.js';

export const BREADTH_URL = 'https://tradermonty.github.io/market-breadth-analysis/market_breadth_data.csv';
export const CREDIT = 'Breadth data: TraderMonty (tradermonty.github.io/market-breadth-analysis)';
const CACHE = path.join(DATA, 'breadth', 'latest.json');
const MAX_STALE_DAYS = 5;

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines.shift().split(',');
  return lines.map(l => { const c = l.split(','); return Object.fromEntries(head.map((h, i) => [h, c[i]])); });
}
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

// Keep only the last 40 rows and the columns we use, so the cache stays tiny.
function slim(rows) {
  return rows.slice(-40).map(r => ({ date: r.Date, idx200: num(r.Breadth_Index_Raw), ma200: num(r.Breadth_Index_200MA), ma8: num(r.Breadth_Index_8MA),
    above200: num(r.Above_Count_200), elig200: num(r.Eligible_Count_200), above50: num(r.Above_Count_50), elig50: num(r.Eligible_Count_50) })).filter(r => r.date);
}

function readCache() { try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return null; } }

async function load(today) {
  const c = readCache();
  if (c && c.fetchedOn === today) return { ...c, from: 'cache' };
  try {
    const r = await fetch(BREADTH_URL, { headers: { 'User-Agent': 'Mozilla/5.0 (alphaline)' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rows = slim(parseCsv(await r.text()));
    if (!rows.length) throw new Error('empty file');
    const out = { fetchedOn: today, rows };
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify(out));
    return { ...out, from: 'network' };
  } catch (e) {
    if (c) return { ...c, from: 'old cache', error: e.message };
    return { rows: [], from: 'none', error: e.message };
  }
}

// Turn the rows into plain facts. Pure: `today` (a YYYY-MM-DD in New York) is passed in.
export function readBreadth(rows, today, weakBelowPct = 50) {
  const last = rows.at(-1);
  if (!last) return null;
  const pct200 = last.elig200 ? (last.above200 / last.elig200) * 100 : last.idx200 != null ? last.idx200 * 100 : null;
  const pct50 = last.elig50 ? (last.above50 / last.elig50) * 100 : null;
  const back = rows.at(-6) || rows[0];
  const ma8Dir = last.ma8 > back.ma8 + 0.003 ? 'rising' : last.ma8 < back.ma8 - 0.003 ? 'falling' : 'flat';
  const ma8Below = last.ma8 != null && last.ma200 != null && last.ma8 < last.ma200;
  const age = parseYMD(today) - parseYMD(last.date);
  const stale = age > MAX_STALE_DAYS;
  const weak = pct200 != null && pct200 < weakBelowPct && ma8Below;
  const sentence = `${round(pct200, 0)}% of S&P 500 stocks are above their 200-day average` + (pct50 != null ? ` and ${round(pct50, 0)}% are above their 50-day average` : '')
    + `. The 8-day average of that reading is ${ma8Dir}, and sits ${ma8Below ? 'below' : 'above'} its 200-day average.`;
  return { dataDate: last.date, daysOld: age, stale, pctAbove200: round(pct200, 1), pctAbove50: round(pct50, 1), ma8: round(last.ma8, 3), ma200: round(last.ma200, 3),
    ma8Direction: ma8Dir, ma8BelowMa200: ma8Below, weak, sentence };
}

export async function getBreadth({ today, weakBelowPct } = {}) {
  const d = await load(today);
  const facts = readBreadth(d.rows, today, weakBelowPct);
  if (!facts) return { available: false, reason: d.error || 'no data', source: CREDIT };
  const warnings = [];
  if (facts.stale) warnings.push(`This data is ${facts.daysOld} days old (last row ${facts.dataDate}). Treat it as out of date.`);
  if (d.from === 'old cache') warnings.push(`Could not refresh (${d.error}); showing the last saved copy.`);
  return { available: true, ...facts, warnings, source: CREDIT, note: 'Facts about how many stocks are rising, not a forecast.' };
}
