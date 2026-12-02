// Shared risk settings and date helpers for the risk tools (breaker, gate, exposure, digest).
// Day, week and month boundaries are New York calendar dates. Dates are parsed by hand as Y-M-D,
// never with new Date('YYYY-MM-DD'), which reads UTC midnight and lands on the day before in New York.
import { loadConfig } from './config.js';

// Defaults. Override any of them in config.json under "risk". Limits are in R (one R = what you risk on a trade),
// so they work with any account size.
export const RISK_DEFAULTS = {
  maxTradesPerDay: 3,        // done for the day after this many trades
  dailyLossR: 2,             // stop for the day when the day is down this many R
  losingStreakN: 2,          // this many losing trades in a row starts a cooldown
  weeklyLossR: 5,            // stop for the week (Monday to Sunday) when down this many R
  monthlyLossR: 8,           // stop for the month when down this many R
  newsWindowMin: 15,         // no new trade within this many minutes of a high-impact release
  maxPositionPct: 100,       // a position bigger than this % of the account is blocked
  sizeToleranceX: 1.1,       // actual risk may be this many times the planned risk before it counts as oversize
  blockSameDayReentryAfterLoss: true,
  breadthWeakBelowPct: 50,   // "weak" = fewer than this % of S&P 500 stocks above their 200-day average
  recentTradesForBreaks: 5,  // look at this many latest trades for rule breaks
  reduceAfterRuleBreaks: 2,  // this many rule breaks in those trades reduces the day's risk
  postureMultiplier: { normal: 1, reduced: 0.5, none: 0 },
};

export function riskConfig() {
  const c = loadConfig();
  const r = c.risk || {};
  return { ...RISK_DEFAULTS, ...r, postureMultiplier: { ...RISK_DEFAULTS.postureMultiplier, ...(r.postureMultiplier || {}) },
    account: { size: 10000, riskPct: 1, ...(c.account || {}) } };
}

export const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

// A date as a day number so we can add days and find weekdays without time zones.
export function parseYMD(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || '').trim());
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCMonth() !== +m[2] - 1) return null; // 2026-02-31 and the like
  return Math.round(t / 86400000);
}
export function fromDay(n) {
  const d = new Date(n * 86400000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
export const weekday = n => (new Date(n * 86400000).getUTCDay() + 6) % 7; // Monday 0 ... Sunday 6
export const weekStartDay = n => n - weekday(n);
export function monthStartDay(n) { const d = new Date(n * 86400000); return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 86400000); }
export function nextMonthStartDay(n) { const d = new Date(n * 86400000); return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 86400000); }
export function nextWeekdayDay(n) { let x = n + 1; while (weekday(x) > 4) x++; return x; }
