// Circuit breaker: "is new risk allowed today?" from your own journal.
// Adapted from drawdown-circuit-breaker in tradermonty/claude-trading-skills (MIT, Copyright (c) 2026 TraderMonty).
// Changes for Alphaline: reads data/journal.csv instead of thesis files, limits are in R instead of % of account,
// and the journal only has dates, so every release is "the next New York date" instead of a number of hours.
// It is advice for your own discipline. It cannot block anything at your broker.
import { tradeRows } from './journal.js';
import { riskConfig, round, parseYMD, fromDay, weekStartDay, monthStartDay, nextMonthStartDay, nextWeekdayDay, weekday } from './risk.js';

const sumR = ts => round(ts.reduce((a, t) => a + t.r, 0));

export function circuitBreaker({ which = 'mine', asOf, cfg = riskConfig() } = {}) {
  const day = parseYMD(asOf);
  if (day == null) throw new Error('asOf must be a date like 2026-01-05');
  const { trades: all, skipped, total } = tradeRows(which);
  const trades = all.filter(t => t.day <= day);
  const today = trades.filter(t => t.day === day);
  const week = trades.filter(t => t.day >= weekStartDay(day));
  const month = trades.filter(t => t.day >= monthStartDay(day));
  const rules = [];
  const add = (id, level, detail, until) => rules.push({ id, level, detail, until });

  if (today.length >= cfg.maxTradesPerDay) add('max_trades', 'HALTED', `You have taken ${today.length} trades today and your limit is ${cfg.maxTradesPerDay}. You are done for the day.`, fromDay(nextWeekdayDay(day)));
  if (sumR(today) <= -cfg.dailyLossR) add('daily_loss', 'HALTED', `Today is ${sumR(today)}R and your daily stop is -${cfg.dailyLossR}R.`, fromDay(nextWeekdayDay(day)));
  if (sumR(week) <= -cfg.weeklyLossR) add('weekly_loss', 'HALTED', `This week is ${sumR(week)}R and your weekly stop is -${cfg.weeklyLossR}R.`, fromDay(weekStartDay(day) + 7));
  if (sumR(month) <= -cfg.monthlyLossR) add('monthly_loss', 'HALTED', `This month is ${sumR(month)}R and your monthly stop is -${cfg.monthlyLossR}R.`, fromDay(nextMonthStartDay(day)));

  // A losing streak: the last N trades on or before today are all losses. The cooldown lasts through the date of the last loss.
  const lastN = trades.slice(-cfg.losingStreakN);
  if (cfg.losingStreakN > 0 && lastN.length === cfg.losingStreakN && lastN.every(t => t.r < 0)) {
    const lastLossDay = lastN.at(-1).day;
    if (lastLossDay === day) add('losing_streak', 'COOLDOWN', `Your last ${cfg.losingStreakN} trades were losses (${lastN.map(t => t.r + 'R').join(', ')}). Step away for the rest of today.`, fromDay(nextWeekdayDay(day)));
  }

  const level = rules.some(r => r.level === 'HALTED') ? 'HALTED' : rules.length ? 'COOLDOWN' : 'TRADING_ALLOWED';
  const notes = [];
  if (!all.length) notes.push('Your journal has no trades yet, so nothing is limiting you. Log trades and this starts working.');
  if (skipped.length) notes.push(`Based on ${all.length} of ${total} journal rows. ${skipped.length} could not be read: ${skipped.slice(0, 3).map(s => `row ${s.row} (${s.why})`).join('; ')}${skipped.length > 3 ? '…' : ''}.`);
  if (weekday(day) > 4) notes.push('This date is a weekend; the US market is closed.');
  return {
    asOf: fromDay(day), recommendation: level, rules,
    today: { trades: today.length, r: sumR(today), tradesLeft: Math.max(0, cfg.maxTradesPerDay - today.length) },
    week: { r: sumR(week) }, month: { r: sumR(month) },
    limits: { maxTradesPerDay: cfg.maxTradesPerDay, dailyLossR: cfg.dailyLossR, losingStreakN: cfg.losingStreakN, weeklyLossR: cfg.weeklyLossR, monthlyLossR: cfg.monthlyLossR },
    notes, rowsUsed: all.length, rowsTotal: total,
  };
}
