// Leak finder: which repeating pattern in your trading costs you the most, using only what you knew when you entered.
// Adapted from backend/leaks.py in simonro/Trading-Journal-AI (MIT, Copyright (c) 2026 Tape to Edge).
// Same method: groups of at least 20 trades that share one thing known at entry and lose money, worst first, each picked after removing
// the trades already counted (so no trade is counted twice), with a Welch t-test against your other trades to say how likely a gap is real.
// Changes for Alphaline: it ranks in R instead of dollars, and uses the dimensions this journal can show. The journal has dates but no
// time column, so typed trades have no timing groups; "same symbol after a loss today" stands in. IMPORTED trades do carry their open and
// close times in the import marker, so they also get a minutes-since-a-loss group and a holding-time comparison. The 15-minute window is
// the idea from the revenge-trade detector in GeneBO98/tradetally (Apache-2.0); no code was copied.
// It describes your history. It does not predict anything.
import { tradeRows } from './journal.js';
import { riskConfig, round, fromDay, parseYMD } from './risk.js';

export const MIN_TRADES = 20;      // a group needs this many trades, and so does "everything else"
export const RECENT_DAYS = 30;
export const RECENT_MIN_TRADES = 10;
const MAX_LEAKS = 3, MAX_EDGES = 2, MAX_NEW = 2;
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const pvariance = a => { const m = mean(a); return a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length; };
const median = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

// Welch t between two samples (population variances, as in the project this came from). 0 when a sample is too small;
// ±99 when both samples are constant and differ, so the number stays finite.
export function welchT(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const diff = mean(a) - mean(b);
  const se = Math.sqrt(pvariance(a) / a.length + pvariance(b) / b.length);
  if (!se) return diff ? Math.sign(diff) * 99 : 0;
  return diff / se;
}
export const confidence = t => (Math.abs(t) >= 2 ? 'solid' : Math.abs(t) >= 1 ? 'likely' : 'noise');
const CONF_TEXT = { solid: 'a clear gap, unlikely to be chance', likely: 'probably real, but keep watching', noise: 'could easily be noise' };
// Groups that tell you nothing as "what is working": a usual-size trade, or a day that is flat or at its high (that is a result, not a choice).
const NOT_AN_EDGE = f => f.bucket === 'Your usual size' || f.dimension === 'day_state';

export const SOON_MINUTES = 15;     // "straight back in" after a losing exit
export const HOLD_MIN_TRADES = 10;  // winners and losers each need this many timed trades before holding times are compared
const SPAN = /\[imported:[^\]]*:(\d{8})T(\d{6})>(\d{8})T(\d{6})\]/;
const seconds = (d, t) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)) / 1000;
// Open and close times of an imported row (New York clock), or null for a typed one.
function span(t) {
  const m = SPAN.exec(t.notes || '');
  return m ? { openDay: m[1], open: seconds(m[1], m[2]), close: seconds(m[3], m[4]), assumed: /no closing trade in the statement/.test(t.notes) } : null;
}
// Per trade: minutes since the latest losing exit earlier on the day it was opened (null if none), and how long it was held.
function timing(trades) {
  const spans = trades.map(span);
  const losses = trades.map((t, i) => (spans[i] && t.r < 0 && !spans[i].assumed ? { i, ...spans[i] } : null)).filter(Boolean);
  return spans.map((s, i) => {
    if (!s) return { minsSinceLoss: null, holdMinutes: null };
    const day = d => new Date(d * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    const before = losses.filter(l => l.i !== i && l.close <= s.open && day(l.close) === s.openDay);
    return { minsSinceLoss: before.length ? (s.open - Math.max(...before.map(l => l.close))) / 60 : null,
      holdMinutes: s.assumed ? null : (s.close - s.open) / 60 };
  });
}
// Are losers held longer than winners? Medians, imported trades with a real closing time only.
export function holdingTimes(rows, min = HOLD_MIN_TRADES) {
  const timed = rows.filter(r => r.holdMinutes != null);
  const w = timed.filter(r => r.r > 0).map(r => r.holdMinutes), l = timed.filter(r => r.r < 0).map(r => r.holdMinutes);
  if (w.length < min || l.length < min) return null;
  return { winners: { trades: w.length, medianMinutes: round(median(w)) }, losers: { trades: l.length, medianMinutes: round(median(l)) } };
}

// Add what was known when each trade was entered: its number in the day, losses just before, how the day stood, size against usual.
export function derive(trades) {
  const risks = trades.map(t => (t.shares != null && t.entry != null && t.stop != null ? t.shares * Math.abs(t.entry - t.stop) : null)).filter(v => v > 0);
  const usual = risks.length >= 10 ? median(risks) : null;
  const times = timing(trades);
  const out = [];
  let day = null, no = 0, run = 0, peak = 0, streak = 0, lossSyms = new Set(), anyLoss = false;
  for (const [i, t] of trades.entries()) {
    if (t.day !== day) { day = t.day; no = 0; run = 0; peak = 0; streak = 0; lossSyms = new Set(); anyLoss = false; }
    no++;
    const risk = t.shares != null && t.entry != null && t.stop != null ? t.shares * Math.abs(t.entry - t.stop) : null;
    out.push({ ...t, ...times[i], id: t.n, tradeNo: no, lossStreak: streak, dayRun: run, dayPeak: peak, afterLoss: anyLoss, sameSymbolAfterLoss: lossSyms.has(t.symbol),
      sizeRatio: usual && risk ? risk / usual : null, imported: t.imported, dow: (new Date(t.day * 86400000).getUTCDay() + 6) % 7 });
    run += t.r; peak = Math.max(peak, run);
    if (t.r < 0) { streak++; lossSyms.add(t.symbol); anyLoss = true; } else streak = 0;
  }
  return out;
}

const DIMENSIONS = [
  ['trade_no', 'Trade of the day', r => (r.tradeNo === 1 ? '1st' : r.tradeNo <= 3 ? '2nd-3rd' : r.tradeNo <= 6 ? '4th-6th' : '7th or later')],
  ['loss_streak', 'Losses just before', r => (r.lossStreak === 0 ? 'No loss just before' : r.lossStreak === 1 ? 'After 1 loss' : 'After 2+ losses in a row')],
  ['reentry', 'Back in after a loss', r => (!r.afterLoss ? null : r.sameSymbolAfterLoss ? 'Same symbol as a loss today' : 'A different symbol after a loss today')],
  ['since_loss', 'Timing after a loss (imported trades)', r => (r.minsSinceLoss == null ? null : r.minsSinceLoss <= SOON_MINUTES ? `Within ${SOON_MINUTES} minutes of a loss` : `More than ${SOON_MINUTES} minutes after a loss`)],
  ['day_state', 'How the day stood', r => (r.dayRun < 0 ? 'Day already red' : r.dayPeak > r.dayRun ? 'Giving back a green day' : 'Flat or at the day high')],
  ['size', 'Size', r => (r.sizeRatio == null ? null : r.sizeRatio >= 1.5 ? '1.5x or more your usual size' : r.sizeRatio <= 2 / 3 ? 'Under 2/3 of your usual size' : 'Your usual size')],
  ['side', 'Direction', r => r.side || null],
  ['weekday', 'Day of week', r => DOW[r.dow]],
  ['symbol', 'Symbol', r => r.symbol || null],
  ['setup', 'Setup', r => (r.imported && !r.setup ? null : /^(none|no setup|-)?$/i.test(r.setup) ? 'No setup written down' : r.setup)],
  ['emotion', 'How I felt', r => r.emotion || null],
];
const REST_LABEL = { since_loss: 'your other timed trades after a loss', reentry: 'your other trades after a loss', emotion: 'your other trades with a feeling logged', size: 'your other trades with a size', setup: 'your other trades' };
const DIARY = new Set(['emotion', 'setup']); // typed by you, so only as good as your honesty and consistency

// Every (dimension, bucket) group with enough trades, measured against the rest of that dimension.
export function bucketTable(rows, minTrades = MIN_TRADES) {
  const out = [];
  for (const [dim, label, fn] of DIMENSIONS) {
    const groups = new Map();
    for (const r of rows) { const k = fn(r); if (k != null && k !== '') (groups.get(k) || groups.set(k, []).get(k)).push(r); }
    const members = new Set([...groups.values()].flat());
    for (const [k, g] of groups) {
      const inside = new Set(g);
      const rest = [...members].filter(r => !inside.has(r)).map(r => r.r);
      if (g.length < minTrades || rest.length < minTrades) continue;
      const rs = g.map(r => r.r);
      out.push({ id: `${dim}:${k}`, dimension: dim, dimensionLabel: label, bucket: String(k), trades: g.length, netR: round(rs.reduce((a, b) => a + b, 0)), avgR: round(mean(rs)),
        restAvgR: round(mean(rest)), winRate: Math.round(rs.filter(v => v > 0).length / rs.length * 100), restLabel: REST_LABEL[dim] || 'your other trades',
        t: round(welchT(rs, rest)), excessR: round((mean(rs) - mean(rest)) * g.length), tradeIds: g.map(r => r.id), diaryBased: DIARY.has(dim) });
    }
  }
  return out;
}

const sgn = v => (v > 0 ? '+' : '') + v;
function finish(f) {
  const { excessR, ...rest } = f;
  const conf = confidence(f.t);
  return { ...rest, confidence: conf,
    sentence: `${f.dimensionLabel}: ${f.bucket}. ${f.trades} trades, ${sgn(f.netR)}R in total, ${sgn(f.avgR)}R per trade against ${sgn(f.restAvgR)}R for ${f.restLabel}. Confidence: ${CONF_TEXT[conf]}.` };
}

const bucketNets = rows => { const m = new Map(); for (const [dim, , fn] of DIMENSIONS) for (const r of rows) { const k = fn(r); if (k != null && k !== '') m.set(`${dim}:${k}`, (m.get(`${dim}:${k}`) || 0) + r.r); } return m; };

export function findLeaks(rows, minTrades = MIN_TRADES) {
  const full = bucketTable(rows, minTrades), byId = new Map(full.map(f => [f.id, f]));
  const leaks = [], taken = new Set();
  let pool = [...rows];
  for (let i = 0; i < MAX_LEAKS; i++) {
    // It must lose on what is left AND over the whole range, so a leak is never shown in profit.
    const cands = bucketTable(pool, minTrades).filter(f => f.netR < 0 && !taken.has(f.id) && byId.get(f.id)?.netR < 0);
    if (!cands.length) break;
    const pick = cands.reduce((a, b) => (b.netR < a.netR ? b : a));
    const base = { ...byId.get(pick.id), dedupCostR: round(-pick.netR) };
    const earlier = new Set(leaks.flatMap(l => l.tradeIds));
    base.overlapTrades = base.tradeIds.filter(id => earlier.has(id)).length;
    leaks.push(base); taken.add(pick.id);
    const drop = new Set(pick.tradeIds);
    pool = pool.filter(r => !drop.has(r.id));
  }
  const leakIds = new Set(leaks.map(l => l.id));
  const edges = [], seen = new Set();
  for (const f of full.filter(f => f.netR > 0 && f.t >= 1 && !leakIds.has(f.id) && !NOT_AN_EDGE(f)).sort((a, b) => b.excessR - a.excessR)) {
    if (seen.has(f.dimension)) continue;
    edges.push(f); seen.add(f.dimension);
    if (edges.length === MAX_EDGES) break;
  }
  const last = Math.max(...rows.map(r => r.day)), start = last - (RECENT_DAYS - 1);
  const recentRows = rows.filter(r => r.day >= start);
  const recent = new Map(bucketTable(recentRows, RECENT_MIN_TRADES).map(f => [f.id, f]));
  for (const l of leaks) { const rf = recent.get(l.id); l.recent = rf ? { trades: rf.trades, netR: rf.netR } : null; }
  const fullNet = bucketNets(rows);
  const fresh = [...recent.values()].filter(f => f.netR < 0 && !leakIds.has(f.id) && (fullNet.get(f.id) || 0) >= 0).sort((a, b) => a.netR - b.netR).slice(0, MAX_NEW);
  return {
    leaks: leaks.map(finish), edges: edges.map(finish), newThisMonth: fresh.map(f => ({ ...finish(f), recent: { trades: f.trades, netR: f.netR } })),
    totalCostR: round(leaks.reduce((a, l) => a + l.dedupCostR, 0)), groupsChecked: full.length, recentFrom: fromDay(start),
  };
}

export function leakFinder({ which = 'mine', cfg = riskConfig() } = {}) {
  const { trades: all, skipped, total } = tradeRows(which);
  const rows = derive(all);
  const base = { which, tradesUsed: rows.length, minTrades: MIN_TRADES, netR: round(rows.reduce((a, t) => a + t.r, 0)),
    note: 'This describes your past trades. It does not predict anything.' };
  const notes = [];
  if (skipped.length) notes.push(`${skipped.length} of ${total} journal rows could not be read and are not counted.`);
  if (rows.length < MIN_TRADES * 2) {
    return { ...base, enough: false, leaks: [], edges: [], newThisMonth: [], notes: [...notes, `Needs at least ${MIN_TRADES} trades in a group and ${MIN_TRADES} others to say anything, so roughly ${MIN_TRADES * 2} trades. You have ${rows.length}. Keep logging, or try the practice quarter.`] };
  }
  const r = findLeaks(rows);
  if (!r.leaks.length) notes.push('No group of 20+ trades is losing money against the rest. That is good news.');
  notes.push(`Looked at ${r.groupsChecked} groups. When you check many groups, the worst few will look bad by chance, so trust "clear gap" far more than "could easily be noise".`);
  if (rows.some(t => t.imported)) notes.push('Some trades were imported. Their size, setup and feeling are unknown, so they are left out of those groups. Imported results use the 1R you confirmed, so check it if the numbers look off.');
  if (r.leaks.some(l => l.diaryBased)) notes.push('Setup and feeling groups depend on what you typed, so they are only as reliable as your habit of logging them the same way.');
  const holding = holdingTimes(rows);
  if (holding) notes.push(`Holding time (median, imported trades): winners ${holding.winners.medianMinutes} min over ${holding.winners.trades} trades, losers ${holding.losers.medianMinutes} min over ${holding.losers.trades}.${holding.losers.medianMinutes >= 1.5 * holding.winners.medianMinutes ? ' You sit in losers noticeably longer than winners.' : ''}`);
  return { ...base, enough: true, ...r, ...(holding && { holding }), withoutLeaksR: round(base.netR + r.totalCostR), notes };
}
