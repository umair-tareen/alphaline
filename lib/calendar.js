// P&L calendar: your results by day, in R, from the journal. The idea of a calendar view comes from LuxAlgo/trade-journal (MIT); no code copied.
import { tradeRows } from './journal.js';
import { round } from './risk.js';

export function pnlCalendar({ which = 'mine', month } = {}) {
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must look like 2026-08');
  const { trades, skipped } = tradeRows(which);
  const months = [...new Set(trades.map(t => t.date.slice(0, 7)))].sort();
  const shown = month || months.at(-1) || null;
  const byDay = new Map();
  for (const t of trades.filter(t => t.date.slice(0, 7) === shown)) {
    const d = byDay.get(t.date) || { date: t.date, r: 0, trades: 0 };
    d.r += t.r; d.trades++; byDay.set(t.date, d);
  }
  const days = [...byDay.values()].map(d => ({ ...d, r: round(d.r) })).sort((a, b) => a.date.localeCompare(b.date));
  return { which, month: shown, months, days, totalR: round(days.reduce((a, d) => a + d.r, 0)), trades: days.reduce((a, d) => a + d.trades, 0),
    greenDays: days.filter(d => d.r > 0).length, redDays: days.filter(d => d.r < 0).length, rowsSkipped: skipped.length };
}
