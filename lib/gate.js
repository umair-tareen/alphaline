// Pre-trade discipline gate: GO, REVIEW_REQUIRED or NO_GO before you place a trade by hand.
// Adapted from pre-trade-discipline-gate in tradermonty/claude-trading-skills (MIT, Copyright (c) 2026 TraderMonty).
// Changes for Alphaline: the checks your journal, the news calendar and the circuit breaker can answer are computed by code,
// so nobody (you or an AI) can just say "yes". Only two checks are your own judgment. Decisions are logged to data/gate-log.jsonl.
// Advisory only. The desk is read-only and has no way to place or stop an order.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.js';
import { tradeRows } from './journal.js';
import { circuitBreaker } from './breaker.js';
import { riskToday, posture } from './exposure.js';
import { SPECS, resolveSymbol } from './futures.js';
import { riskConfig, round, parseYMD } from './risk.js';
import { todayET, nowSec, etParts } from './time.js';

export const GATE_LOG = path.join(DATA, 'gate-log.jsonl');

// Pure: all outside facts come in through `ctx` (breaker, posture, today's trades, calendar, the clock).
export function evaluateGate(input, ctx) {
  const { cfg } = ctx;
  const checks = [];
  const add = (id, label, status, detail, kind = 'computed') => checks.push({ id, label, status, detail, kind });

  // Computed from your journal and rules
  const b = ctx.breaker;
  const hit = id => b.rules.find(r => r.id === id);
  add('daily_stop', 'Daily loss limit not hit', hit('daily_loss') ? 'fail' : 'pass', hit('daily_loss')?.detail || `Today is ${b.today.r}R, limit -${cfg.dailyLossR}R.`);
  add('max_trades', 'Trades left today', hit('max_trades') ? 'fail' : 'pass', hit('max_trades')?.detail || `${b.today.tradesLeft} left of ${cfg.maxTradesPerDay}.`);
  add('cooldown', 'No losing-streak cooldown', hit('losing_streak') ? 'fail' : 'pass', hit('losing_streak')?.detail || 'No cooldown active.');
  add('week_month', 'Weekly and monthly stops not hit', hit('weekly_loss') || hit('monthly_loss') ? 'fail' : 'pass', (hit('weekly_loss') || hit('monthly_loss'))?.detail || `Week ${b.week.r}R, month ${b.month.r}R.`);
  add('posture', 'Risk posture allows a trade', ctx.posture.posture === 'none' ? 'fail' : 'pass', ctx.posture.headline);

  // News window
  if (!ctx.calendar.ok) add('news', `No high-impact release within ${cfg.newsWindowMin} minutes`, 'unknown', `The news calendar could not be read (${ctx.calendar.error || 'unknown error'}). Check the calendar yourself.`);
  else {
    const near = ctx.calendar.events.filter(e => e.impact === 'High' && Math.abs(e.sec - ctx.now) <= cfg.newsWindowMin * 60);
    add('news', `No high-impact release within ${cfg.newsWindowMin} minutes`, near.length ? 'fail' : 'pass', near.length ? `${near.map(e => `${e.timeET} ${e.event}`).join('; ')} is too close.` : 'Nothing scheduled that close.');
  }

  // Revenge risk: same symbol, same day, after a loss
  if (cfg.blockSameDayReentryAfterLoss && input.symbol) {
    const sym = String(input.symbol).toUpperCase();
    const prior = ctx.todayTrades.filter(t => t.symbol === sym && t.r < 0);
    add('reentry', 'Not re-entering a symbol that just stopped you out', prior.length ? 'fail' : 'pass', prior.length ? `You lost ${prior.at(-1).r}R on ${sym} earlier today. Wait for tomorrow or a new plan.` : `No losing ${sym} trade today.`);
  }

  // Size against the risk rule
  const allowedPct = ctx.posture.riskPctPerTrade;
  const budget = cfg.account.size * allowedPct / 100;
  let actualRisk = null, sizeDetail = '';
  const entry = input.entry, stop = input.stop;
  if (!(Number.isFinite(entry) && Number.isFinite(stop) && entry !== stop)) add('stop', 'Stop is set and different from entry', 'fail', 'Entry and stop are both needed and must differ. No stop, no trade.');
  else {
    add('stop', 'Stop is set and different from entry', 'pass', `Stop ${stop}, entry ${entry}.`);
    if (input.futuresSymbol && input.contracts != null) {
      const sym = resolveSymbol(input.futuresSymbol), spec = SPECS[sym];
      actualRisk = input.contracts * Math.round(Math.abs(entry - stop) / spec.tickSize) * spec.tickValue;
      sizeDetail = `${input.contracts} ${sym} contract${input.contracts === 1 ? '' : 's'} risks $${round(actualRisk)}`;
    } else if (input.shares != null) {
      actualRisk = input.shares * Math.abs(entry - stop);
      sizeDetail = `${input.shares} shares risks $${round(actualRisk)}`;
      const value = input.shares * entry, cap = cfg.account.size * cfg.maxPositionPct / 100;
      add('position_value', `Position no bigger than ${cfg.maxPositionPct}% of the account`, value > cap ? 'fail' : 'pass', value > cap ? `$${round(value)} is more than $${round(cap)}.` : `$${round(value)} of $${round(cap)} allowed.`);
    }
    if (actualRisk == null) add('size', 'Size is within your risk rule', 'unknown', 'No share or contract count was given. Size it with risk_size or futures_size first.');
    else add('size', 'Size is within your risk rule', actualRisk > budget * cfg.sizeToleranceX ? 'fail' : 'pass', `${sizeDetail}; your budget is $${round(budget)} (${allowedPct}% of $${cfg.account.size}).`);
  }

  // Judgment calls: only the trader can answer these
  const judge = (id, label, v) => add(id, label, v === true ? 'pass' : v === false ? 'fail' : 'unknown', v === true ? 'You said yes.' : v === false ? 'You said no.' : 'Not answered. Only you can answer this.', 'judgement');
  judge('matches_rules', 'Setup matches an entry rule in my-rules.md, word for word', input.entryMatchesRules);
  judge('stop_at_level', 'Stop is at a level on the chart, not a round number', input.stopAtChartLevel);

  const fails = checks.filter(c => c.status === 'fail'), unknown = checks.filter(c => c.status === 'unknown');
  const decision = fails.length ? 'NO_GO' : unknown.length ? 'REVIEW_REQUIRED' : 'GO';
  const summary = decision === 'GO' ? 'Every check passed. The decision is still yours.'
    : decision === 'NO_GO' ? `Blocked: ${fails.map(c => c.label).join('; ')}.` : `Not enough information: ${unknown.map(c => c.label).join('; ')}.`;
  return { decision, summary, checks, input: { symbol: input.symbol, side: input.side, entry, stop, shares: input.shares, contracts: input.contracts, futuresSymbol: input.futuresSymbol } };
}

export async function runGate(input, { which = 'mine', log = true, now = nowSec(), cfg = riskConfig(), asOf: asOfDate } = {}) {
  const asOf = asOfDate || etParts(now).date; // asOf is for practice and tests; real use is always today
  const risk = await riskToday({ which, asOf, cfg });
  const { getCalendar } = await import('./news.js');
  const calendar = await getCalendar().catch(e => ({ ok: false, error: e.message, events: [] }));
  const day = parseYMD(asOf);
  const todayTrades = tradeRows(which).trades.filter(t => t.day === day);
  const breaker = circuitBreaker({ which, asOf, cfg });
  const out = evaluateGate(input, { cfg, breaker, posture: risk, calendar, todayTrades, now });
  if (log) {
    fs.mkdirSync(path.dirname(GATE_LOG), { recursive: true });
    fs.appendFileSync(GATE_LOG, JSON.stringify({ at: new Date(now * 1000).toISOString(), date: asOf, decision: out.decision, input: out.input, failed: out.checks.filter(c => c.status !== 'pass').map(c => c.id) }) + '\n');
  }
  return { asOf, ...out, logged: !!log };
}

export function readGateLog(limit = 30) {
  try { return fs.readFileSync(GATE_LOG, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map(l => JSON.parse(l)); } catch { return []; }
}
