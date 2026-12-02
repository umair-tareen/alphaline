// "How much risk today?": a posture (normal, reduced or none) worked out from YOUR rules, as a multiplier on your usual risk per trade.
// Inspired by exposure-coach in tradermonty/claude-trading-skills (MIT, Copyright (c) 2026 TraderMonty).
// That skill blends several paid-data reports into a market-exposure ceiling. This one is deliberately simpler and uses only things
// Alphaline has: your circuit breaker, your recent rule breaks, free market breadth data, and the news calendar.
// It says what your rules say. It does not forecast the market. Sizing tools stay pure calculators; only the gate blocks.
import { tradeRows } from './journal.js';
import { circuitBreaker } from './breaker.js';
import { getBreadth } from './breadth.js';
import { getCalendar } from './news.js';
import { riskConfig, round, parseYMD } from './risk.js';
import { todayET, nowSec } from './time.js';

// Pure: everything it needs is passed in.
export function posture({ breaker, breadth, recentBreaks, calendarToday, cfg }) {
  const reasons = [];
  const mult = cfg.postureMultiplier;
  let level = 'normal';
  const bump = (to, id, text) => { reasons.push({ id, text, effect: to }); if (to === 'none' || (to === 'reduced' && level === 'normal')) level = to; };

  if (breaker.recommendation !== 'TRADING_ALLOWED') for (const r of breaker.rules) bump('none', r.id, r.detail);
  if (recentBreaks >= cfg.reduceAfterRuleBreaks) bump('reduced', 'rule_breaks', `${recentBreaks} of your last ${cfg.recentTradesForBreaks} trades broke your rules.`);
  if (breaker.week.r <= -cfg.weeklyLossR / 2 && breaker.recommendation === 'TRADING_ALLOWED') bump('reduced', 'week_half_down', `This week is ${breaker.week.r}R, past half of your -${cfg.weeklyLossR}R weekly stop.`);
  if (breadth?.available && !breadth.stale && breadth.weak) bump('reduced', 'weak_breadth', `Breadth is weak: ${breadth.pctAbove200}% of S&P 500 stocks are above their 200-day average and the 8-day average is below its 200-day.`);

  const notes = [];
  if (!breadth?.available) notes.push(breadth?.reason === 'past date' ? 'Market breadth is only used for today.' : 'Market breadth was unavailable, so it was not used.');
  else if (breadth.stale) notes.push(`Market breadth is ${breadth.daysOld} days old, so it was not used.`);
  if (calendarToday?.ok === false) notes.push('The news calendar was unavailable. Check for releases yourself before you trade.');
  const events = (calendarToday?.events || []).map(e => `${e.timeET} ${e.event}`);
  if (events.length) notes.push(`High-impact releases today (New York time): ${events.join('; ')}. Your rules keep you out for ${cfg.newsWindowMin} minutes either side.`);

  const baseRiskPct = cfg.account.riskPct;
  const riskPct = round(baseRiskPct * mult[level], 3);
  const tradesLeft = level === 'none' ? 0 : breaker.today.tradesLeft;
  const headline = level === 'none' ? 'Your rules say no new trades today.'
    : level === 'reduced' ? `Your rules say risk less today: ${riskPct}% per trade instead of ${baseRiskPct}%.`
    : `Your rules allow your normal ${baseRiskPct}% risk per trade, with ${tradesLeft} trade${tradesLeft === 1 ? '' : 's'} left today.`;
  return { posture: level, headline, riskPctPerTrade: riskPct, usualRiskPct: baseRiskPct, multiplier: mult[level], tradesLeft, reasons, notes,
    note: 'This reports your own rules and facts. It is not a prediction of what the market will do.' };
}

export async function riskToday({ which = 'mine', asOf = todayET(), cfg = riskConfig() } = {}) {
  const breaker = circuitBreaker({ which, asOf, cfg });
  const day = parseYMD(asOf);
  const { trades } = tradeRows(which);
  const recent = trades.filter(t => t.day <= day).slice(-cfg.recentTradesForBreaks);
  const live = asOf === todayET(); // breadth and the calendar describe today, so they are not applied to a past practice date
  const [breadth, cal] = await Promise.all([
    live ? getBreadth({ today: asOf, weakBelowPct: cfg.breadthWeakBelowPct }).catch(e => ({ available: false, reason: e.message })) : { available: false, reason: 'past date' },
    getCalendar().catch(e => ({ ok: false, error: e.message, events: [] })),
  ]);
  const calendarToday = { ok: cal.ok || !live, events: cal.events.filter(e => e.date === asOf && e.impact === 'High') };
  const p = posture({ breaker, breadth, recentBreaks: recent.filter(t => t.followed === 'no').length, calendarToday, cfg });
  return { asOf, ...p, breaker: { recommendation: breaker.recommendation, today: breaker.today, week: breaker.week, month: breaker.month, rules: breaker.rules, notes: breaker.notes }, breadth };
}
