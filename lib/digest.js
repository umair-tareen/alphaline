// Weekly digest: where your mistakes are made, counted from your journal by code.
// Adapted from weekly-performance-digest and trade-performance-coach in tradermonty/claude-trading-skills
// (MIT, Copyright (c) 2026 TraderMonty). Changes for Alphaline: it reads data/journal.csv, and the mistake categories are
// the ones this journal can actually show (rule breaks, overtrading, re-entering after a loss, no stop, oversize, no setup).
// A trade can have more than one mistake; the totals de-duplicate so the same loss is never counted twice.
import { tradeRows, tradeMetrics } from './journal.js';
import { riskConfig, round, parseYMD, fromDay, weekStartDay } from './risk.js';

const MIN_TRADES = 20; // below this, a "pattern" is probably just luck

function group(trades, keyFn) {
  const m = new Map();
  for (const t of trades) { const k = keyFn(t) || '(blank)'; (m.get(k) || m.set(k, []).get(k)).push(t); }
  return [...m.entries()].map(([name, ts]) => ({ name, trades: ts.length, totalR: round(ts.reduce((a, t) => a + t.r, 0)), winRate: Math.round(ts.filter(t => t.r > 0).length / ts.length * 100) }))
    .sort((a, b) => a.totalR - b.totalR);
}

// Tag each trade with the mistakes it shows. `all` is every trade (for same-day re-entry and trade counts).
export function tagMistakes(trades, all, cfg) {
  const perDay = new Map();
  for (const t of all) perDay.set(t.day, (perDay.get(t.day) || 0) + 1);
  const seenToday = new Map(); // day -> trades so far, in order
  const lossToday = new Map(); // day|symbol -> true after a loss
  const tags = new Map();
  for (const t of all) {
    const mine = [];
    const idx = (seenToday.get(t.day) || 0) + 1; seenToday.set(t.day, idx);
    if (t.followed === 'no') mine.push('rule_break');
    if (idx > cfg.maxTradesPerDay) mine.push('overtrading');
    if (lossToday.get(t.day + '|' + t.symbol)) mine.push('reentry_after_loss');
    if (t.stop == null) { if (!t.imported) mine.push('no_stop'); }
    else if (t.shares != null && t.entry != null) {
      const risk = t.shares * Math.abs(t.entry - t.stop), budget = cfg.account.size * cfg.account.riskPct / 100;
      if (risk > budget * cfg.sizeToleranceX * 1.2) mine.push('oversize');
    }
    if (/^(none|no setup|-)?$/i.test(t.setup) && !(t.imported && !t.setup)) mine.push('no_setup');
    if (t.r < 0) lossToday.set(t.day + '|' + t.symbol, true);
    tags.set(t.n, mine);
  }
  return trades.map(t => ({ ...t, mistakes: tags.get(t.n) || [] }));
}

const LABELS = {
  rule_break: ['Broke my own rules', 'You marked "followed my rules" as no.'],
  overtrading: ['Took more trades than my daily limit', 'Trades beyond your daily maximum.'],
  reentry_after_loss: ['Re-entered a symbol right after a loss', 'Same symbol, same day, after it stopped you out.'],
  no_stop: ['No stop recorded', 'The stop column is blank.'],
  oversize: ['Risked more than my rule allows', 'Shares times stop distance is well over your risk budget.'],
  no_setup: ['No setup written down', 'The setup column is blank or "none".'],
};

export function weeklyDigest({ which = 'mine', asOf, cfg = riskConfig() } = {}) {
  const day = parseYMD(asOf);
  if (day == null) throw new Error('asOf must be a date like 2026-01-09');
  const start = weekStartDay(day), end = start + 6;
  const { trades: all, skipped, total } = tradeRows(which);
  const upTo = all.filter(t => t.day <= end);
  const tagged = tagMistakes(upTo.filter(t => t.day >= start), upTo, cfg);
  const prevWeek = all.filter(t => t.day >= start - 7 && t.day < start);
  const m = tradeMetrics(tagged), pm = tradeMetrics(prevWeek);

  const mistakes = Object.keys(LABELS).map(id => {
    const ts = tagged.filter(t => t.mistakes.includes(id));
    return { id, label: LABELS[id][0], means: LABELS[id][1], trades: ts.length, totalR: round(ts.reduce((a, t) => a + t.r, 0)), examples: ts.slice(0, 3).map(t => `${t.date} ${t.symbol} ${t.r}R`) };
  }).filter(x => x.trades > 0).sort((a, b) => a.totalR - b.totalR);

  const flagged = tagged.filter(t => t.mistakes.length), clean = tagged.filter(t => !t.mistakes.length);
  const rFlagged = round(flagged.reduce((a, t) => a + t.r, 0)), rClean = round(clean.reduce((a, t) => a + t.r, 0));
  const lifetime = tagMistakes(all, all, cfg).filter(t => t.mistakes.length);

  const notes = [];
  if (!tagged.length) notes.push(`No trades in the week of ${fromDay(start)}.`);
  if (all.length < MIN_TRADES) notes.push(`Only ${all.length} trades in the journal. Under ${MIN_TRADES}, treat these as things to watch, not proven patterns.`);
  if (skipped.length) notes.push(`${skipped.length} of ${total} journal rows could not be read and are not counted.`);
  if (all.some(t => t.imported)) notes.push('Imported trades have no stop, setup or feeling, so they are left out of those groups and of the stop, setup and size mistakes. Fill them in the journal to count them.');

  const byDay = group(tagged, t => fromDay(t.day)).sort((a, b) => a.name.localeCompare(b.name));
  const out = {
    week: { from: fromDay(start), to: fromDay(end) }, which, ...m,
    previousWeek: prevWeek.length ? { totalR: pm.totalR, winRate: pm.winRate, trades: pm.trades } : null,
    mistakes, tradesWithMistakes: flagged.length, rOnMistakeTrades: rFlagged, rOnCleanTrades: rClean,
    withoutMistakesNote: flagged.length ? `If you had skipped the ${flagged.length} trade${flagged.length === 1 ? '' : 's'} with a mistake, the week would be ${rClean}R instead of ${m.totalR}R.` : 'No trades with a recorded mistake.',
    bySetup: group(tagged.filter(t => !(t.imported && !t.setup)), t => t.setup), byEmotion: group(tagged.filter(t => !(t.imported && !t.emotion)), t => t.emotion), byDay,
    biggestWinner: tagged.length ? tagged.reduce((a, t) => (t.r > a.r ? t : a)) && summarize(tagged.reduce((a, t) => (t.r > a.r ? t : a))) : null,
    biggestLoser: tagged.length ? summarize(tagged.reduce((a, t) => (t.r < a.r ? t : a))) : null,
    lifetimeMistakeTrades: lifetime.length, notes,
  };
  out.markdown = toMarkdown(out);
  return out;
}

const summarize = t => ({ date: t.date, symbol: t.symbol, r: t.r, setup: t.setup, mistakes: t.mistakes });
const tr = n => `${n} trade${n === 1 ? '' : 's'}`;
const sgn = v => (v == null ? '–' : (v > 0 ? '+' : '') + v);

function toMarkdown(d) {
  const L = [`# Weekly digest: ${d.week.from} to ${d.week.to}`, ''];
  L.push(`**${tr(d.trades)} · ${sgn(d.totalR)}R · win rate ${d.winRate ?? '–'}% · average win ${sgn(d.avgWinR)}R, average loss ${sgn(d.avgLossR)}R · expectancy ${sgn(d.expectancyR)}R per trade · profit factor ${d.profitFactor ?? '–'}**`);
  if (d.previousWeek) L.push(`Last week: ${sgn(d.previousWeek.totalR)}R over ${d.previousWeek.trades} trades.`);
  L.push('', '## Where the mistakes were');
  if (!d.mistakes.length) L.push('No mistakes recorded this week.');
  for (const x of d.mistakes) L.push(`- **${x.label}**: ${x.trades} trade${x.trades === 1 ? '' : 's'}, ${sgn(x.totalR)}R (${x.examples.join('; ')})`);
  L.push('', d.withoutMistakesNote);
  if (d.byEmotion.length) { L.push('', '## By how you felt'); for (const e of d.byEmotion) L.push(`- ${e.name}: ${tr(e.trades)}, ${sgn(e.totalR)}R`); }
  if (d.bySetup.length) { L.push('', '## By setup'); for (const s of d.bySetup) L.push(`- ${s.name}: ${tr(s.trades)}, ${sgn(s.totalR)}R, ${s.winRate}% winners`); }
  if (d.notes.length) L.push('', ...d.notes.map(n => `_${n}_`));
  return L.join('\n');
}
