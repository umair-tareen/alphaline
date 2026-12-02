// The trade journal: one CSV in data/journal.csv that opens in Excel, Numbers or Google Sheets.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT } from './config.js';
import { parseYMD, round } from './risk.js';

export const JOURNAL = path.join(DATA, 'journal.csv');
export const COLUMNS = ['date', 'symbol', 'side', 'entry', 'exit', 'shares', 'stop', 'result_r', 'setup', 'rule_followed', 'emotion', 'notes'];

function ensure() {
  if (!fs.existsSync(JOURNAL)) fs.copyFileSync(path.join(ROOT, 'kit', 'journal-template.csv'), JOURNAL);
}
// Text starting with = + - @ would run as a formula in Excel or Sheets, so it gets a leading ' (numbers like -1.5 are left alone).
export const cell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export function readJournal(which = 'mine') {
  if (which === 'sample' || which === 'quarter') return fs.readFileSync(path.join(ROOT, 'kit', which === 'quarter' ? 'sample-quarter.csv' : 'sample-week.csv'), 'utf8');
  ensure();
  return fs.readFileSync(JOURNAL, 'utf8');
}

export function addTrade(t) {
  ensure();
  const row = COLUMNS.map(c => cell(t[c])).join(',');
  const cur = fs.readFileSync(JOURNAL, 'utf8');
  fs.writeFileSync(JOURNAL, cur + (cur.endsWith('\n') ? '' : '\n') + row + '\n');
  return row;
}

export const splitCsvLine = l => { const out = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };

export function journalRows(which = 'mine') {
  const lines = readJournal(which).trim().split(/\r?\n/);
  const head = lines.shift().split(',');
  return lines.filter(Boolean).map(l => Object.fromEntries(splitCsvLine(l).map((v, i) => [head[i], v.replace(/^'(?=[=+\-@\t\r])/, '')])));
}

// Typed trades for the risk tools. Date-only, so everything counts by New York calendar date.
// R comes from result_r, or is worked out from entry, exit and stop when result_r is blank.
// Rows that cannot be read are counted in `skipped`, never dropped silently.
export function tradeRows(which = 'mine') {
  const raw = journalRows(which);
  const trades = [], skipped = [];
  raw.forEach((x, i) => {
    const day = parseYMD(x.date);
    if (day == null) { skipped.push({ row: i + 2, why: 'date not readable' }); return; }
    const num = v => { const n = parseFloat(v); return v === '' || v == null || !Number.isFinite(n) ? null : n; };
    const entry = num(x.entry), exit = num(x.exit), stop = num(x.stop), shares = num(x.shares);
    let r = num(x.result_r), derived = false;
    if (r == null && entry != null && exit != null && stop != null && entry !== stop) {
      r = ((x.side === 'short' ? entry - exit : exit - entry) / Math.abs(entry - stop)); derived = true;
    }
    if (r == null) { skipped.push({ row: i + 2, why: 'no result (result_r, or entry, exit and stop)' }); return; }
    trades.push({ n: i, day, date: x.date.slice(0, 10), symbol: (x.symbol || '').toUpperCase(), side: x.side, entry, exit, stop, shares, r: round(r, 2), derived,
      imported: /\[imported:/.test(x.notes || ''), setup: (x.setup || '').trim(), followed: (x.rule_followed || '').trim().toLowerCase(), emotion: (x.emotion || '').trim().toLowerCase(), notes: x.notes || '' });
  });
  trades.sort((a, b) => a.day - b.day || a.n - b.n);
  return { trades, skipped, total: raw.length };
}

// Win rate, expectancy and friends over a list of trades (from tradeRows).
export function tradeMetrics(trades) {
  const rs = trades.map(t => t.r);
  const wins = rs.filter(v => v > 0), losses = rs.filter(v => v < 0);
  const sum = a => a.reduce((x, y) => x + y, 0);
  const grossWin = sum(wins), grossLoss = -sum(losses);
  return {
    trades: trades.length, totalR: round(sum(rs)), winRate: rs.length ? Math.round((wins.length / rs.length) * 100) : null,
    avgWinR: wins.length ? round(grossWin / wins.length) : null, avgLossR: losses.length ? round(-grossLoss / losses.length) : null,
    expectancyR: rs.length ? round(sum(rs) / rs.length) : null,                       // average R per trade
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss) : null,                 // null when there are no losses yet
    bestR: rs.length ? Math.max(...rs) : null, worstR: rs.length ? Math.min(...rs) : null,
  };
}

export function journalStats(rows, which = 'mine') {
  const r = rows.map(x => parseFloat(x.result_r)).filter(Number.isFinite);
  const wins = r.filter(v => v > 0).length, breaks = rows.filter(x => x.rule_followed === 'no');
  const rBreak = breaks.map(x => parseFloat(x.result_r)).filter(Number.isFinite).reduce((a, b) => a + b, 0);
  const base = { trades: rows.length, totalR: Math.round(r.reduce((a, b) => a + b, 0) * 100) / 100, winRate: r.length ? Math.round((wins / r.length) * 100) : null, ruleBreaks: breaks.length, rLostOnBreaks: Math.round(rBreak * 100) / 100 };
  const { trades, skipped } = tradeRows(which);
  const m = tradeMetrics(trades);
  const avg = a => (a.length ? round(a.reduce((x, y) => x + y.r, 0) / a.length) : null);
  return { ...base, expectancyR: m.expectancyR, profitFactor: m.profitFactor, avgWinR: m.avgWinR, avgLossR: m.avgLossR, bestR: m.bestR, worstR: m.worstR,
    avgRWhenFollowed: avg(trades.filter(t => t.followed === 'yes')), avgRWhenBroken: avg(trades.filter(t => t.followed === 'no')),
    rowsRead: trades.length, rowsSkipped: skipped.length, skipped };
}

// Position size from the risk rule, done by code so it is never a guess.
// The side comes from the stop when it is not given, and the size never exceeds what the account can buy.
export function sizePosition({ account, riskPct, entry, stop, side, maxPositionPct }) {
  for (const [k, v] of Object.entries({ account, riskPct, entry, stop })) if (!(Number.isFinite(v) && v > 0)) throw new Error(`${k} must be a number above 0`);
  const perShare = Math.abs(entry - stop);
  if (!(perShare > 0)) throw new Error('Entry and stop must be different prices');
  if (side === 'long' && stop > entry) throw new Error('A long needs its stop below the entry');
  if (side === 'short' && stop < entry) throw new Error('A short needs its stop above the entry');
  const sideUsed = side || (stop < entry ? 'long' : 'short');
  const riskDollars = account * (riskPct / 100);
  const byRisk = Math.floor(riskDollars / perShare), byAccount = Math.floor(account / entry);
  const shares = Math.min(byRisk, byAccount);
  const positionValue = Math.round(shares * entry * 100) / 100;
  const out = { side: sideUsed, sideInferred: !side, riskDollars: Math.round(riskDollars * 100) / 100, riskPerShare: Math.round(perShare * 100) / 100, shares, positionValue, maxSharesByAccount: byAccount };
  if (byRisk > byAccount) out.note = `The risk rule allows ${byRisk} shares, but the account can only buy ${byAccount}. Capped at ${byAccount}, so the dollar risk is ${Math.round(byAccount * perShare * 100) / 100}.`;
  const cap = maxPositionPct ?? 100, maxValue = account * cap / 100;
  const warnings = [];
  if (shares === 0) warnings.push(`Risking $${out.riskDollars} with a $${out.riskPerShare} stop buys less than one share. Use a closer stop or skip this trade.`);
  if (positionValue > maxValue) {
    const capped = Math.floor(maxValue / entry);
    warnings.push(`This would be a $${positionValue} position, more than ${cap}% of your $${account} account. The most that fits is ${capped} shares. A stop this tight is risky: price can jump past it.`);
    out.sharesThatFit = capped;
  }
  if (warnings.length) out.warnings = warnings;
  return out;
}
