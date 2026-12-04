// Known-answer checks for the risk tools (journal stats, breaker, gate, futures, digest, leaks). No network, no MCP, no data files of yours (practice journals only).
import { welchT, derive, findLeaks, leakFinder, holdingTimes } from '../lib/leaks.js';
import { tradeRows } from '../lib/journal.js';
import { readBreadth } from '../lib/breadth.js';
import { sizeFutures, resolveSymbol } from '../lib/futures.js';

let bad = 0;
const must = (ok, msg) => { console.log((ok ? 'ok     ' : 'FAILED ') + msg); if (!ok) bad++; };
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;

// Welch t: [1,2,3] against [4,5,6] has means 2 and 5, population variances 2/3 each, so t = -3 / sqrt(4/9) = -4.5
must(near(welchT([1, 2, 3], [4, 5, 6]), -4.5), 'welchT([1,2,3],[4,5,6]) = -4.5');
must(welchT([1], [2, 3]) === 0, 'welchT with a sample of one is 0');
must(welchT([-1, -1], [1, 1]) === -99, 'welchT with two constant samples that differ is -99, not Infinity');

// option greeks against textbook values (S=100, K=100, 1 year, rate 5%, volatility 20%)
{
  const { optionGreeks, blackScholes } = await import('../lib/greeks.js');
  const near = (a, b, e = 0.0005) => Math.abs(a - b) <= e;
  const o = { spot: 100, strike: 100, days: 365, rate: 0.05, vol: 0.2, cfg: { account: { size: 50000, riskPct: 1 } } };
  const c = optionGreeks({ ...o, type: 'call' }), p = optionGreeks({ ...o, type: 'put' });
  must(near(c.modelPrice, 10.4506) && near(p.modelPrice, 5.5735) && near(c.delta, 0.6368) && near(p.delta, -0.3632) && near(c.gamma, 0.01876, 0.00001) && near(c.vegaPerPoint, 0.3752) && near(c.thetaPerDay, -6.414 / 365) && near(p.thetaPerDay, -1.658 / 365), 'greeks: call and put price, delta, gamma, vega per point and theta per day match the textbook values');
  must(near(c.modelPrice - p.modelPrice, 100 - 100 * Math.exp(-0.05), 0.001), 'greeks: put-call parity holds');
  const iv = optionGreeks({ type: 'call', spot: 100, strike: 100, days: 365, rate: 0.05, price: 10.4506, cfg: o.cfg });
  must(near(iv.impliedVol, 0.2, 0.0001) && iv.breakevenAtExpiry === 110.4506 && iv.ifBought.premiumPerContract === 1045.06 && iv.ifBought.contractsWithinBudget === 0, 'greeks: implied volatility recovers 20% from the price; break-even is strike plus premium; one $1,045 contract does not fit a $500 risk budget');
  const cheap = optionGreeks({ type: 'put', spot: 100, strike: 95, expiry: '2026-09-18', asOf: '2026-08-19', price: 1.2, cfg: o.cfg });
  must(cheap.daysToExpiry === 30 && cheap.ifBought.contractsWithinBudget === 4 && cheap.breakevenAtExpiry === 93.8, 'greeks: days come from the two dates; 4 contracts of a 1.20 put fit $500; put break-even is strike minus premium');
  const bad = f => { try { f(); return false; } catch { return true; } };
  must(bad(() => optionGreeks({ ...o, type: 'call', days: 0 })) && bad(() => optionGreeks({ type: 'call', spot: 120, strike: 100, days: 30, price: 1, cfg: o.cfg })) && bad(() => optionGreeks({ type: 'call', spot: 100, strike: 100, days: 30, cfg: o.cfg })), 'greeks: expiry day, a price below exercise value, and a missing price and volatility are errors, never made-up numbers');
}
// P&L calendar
{
  const { pnlCalendar } = await import('../lib/calendar.js');
  const cal = pnlCalendar({ which: 'quarter' }), all = tradeRows('quarter').trades;
  const sum = cal.months.reduce((a, m) => a + pnlCalendar({ which: 'quarter', month: m }).trades, 0);
  const d0 = cal.days[0], same = all.filter(t => t.date === d0.date);
  must(cal.month === cal.months.at(-1) && sum === all.length && d0.trades === same.length && Math.abs(d0.r - same.reduce((a, t) => a + t.r, 0)) < 0.006 && cal.greenDays + cal.redDays <= cal.days.length, 'calendar: opens on the latest month, every trade lands in exactly one month, and a day total is the sum of its trades');
  let err = ''; try { pnlCalendar({ month: '2026-13' }); } catch (e) { err = e.message; }
  must(/month must look like/.test(err) && pnlCalendar({ which: 'quarter', month: '2001-01' }).days.length === 0, 'calendar: a malformed month is refused; an empty month is just empty');
}

// timing from the import marker (imported trades only)
{
  const T = (n, open, close, r, extra = '') => ({ n, day: 20689, symbol: 'X' + n, r, shares: 1, entry: 1, stop: null, setup: '', followed: '', emotion: '', imported: true,
    notes: `[imported:X${n}:20260824T${open}>20260824T${close}]. 1R = $100.${extra}` });
  const d = derive([T(0, '093000', '094000', -1), T(1, '095000', '100000', 1), T(2, '101600', '104600', -0.5), T(3, '105000', '105500', 0.5), { ...T(4, '110000', '110500', 1), notes: 'typed by hand', imported: false }]);
  must(d[0].minsSinceLoss === null && d[1].minsSinceLoss === 10 && d[2].minsSinceLoss === 36 && d[3].minsSinceLoss === 4 && d[4].minsSinceLoss === null, 'timing: minutes since the latest losing exit that day (none before the first; 10, 36 and 4 minutes after; none for a typed trade)');
  must(d[0].holdMinutes === 10 && d[2].holdMinutes === 30 && d[4].holdMinutes === null, 'timing: holding time comes from the marker; a typed trade has none');
  const open = derive([T(0, '093000', '120000', -1), T(1, '100000', '101000', 1)]);
  must(open[1].minsSinceLoss === null, 'timing: a loss that had not closed yet when the trade was opened does not count');
  const exp = derive([T(0, '093000', '160000', -1, ' no closing trade in the statement: expiry on 2026-08-24 assumed, exit $0'), T(1, '170000', '171000', 1)]);
  must(exp[0].holdMinutes === null && exp[1].minsSinceLoss === null, 'timing: an assumed expiry close is not a real exit time, so it gives neither a holding time nor a loss moment');
  const rows = [...Array(10)].flatMap(() => [{ r: 1, holdMinutes: 5 }, { r: -1, holdMinutes: 20 }]);
  const h = holdingTimes(rows);
  must(h.winners.medianMinutes === 5 && h.losers.medianMinutes === 20 && holdingTimes(rows.slice(2)) === null, 'holding times: medians for winners and losers, and nothing is said with fewer than 10 of each');
}

// derive(): the practice week has QQQ lose twice on Jan 5, so the 3rd trade that day follows a loss on the same symbol.
const week = derive(tradeRows('sample').trades);
const third = week[2];
must(third.symbol === 'QQQ' && third.tradeNo === 3 && third.lossStreak === 1 && third.sameSymbolAfterLoss === true && third.afterLoss === true, 'derive: 3rd trade of Jan 5 is QQQ after a QQQ loss, losses-just-before = 1');
must(week[0].tradeNo === 1 && week[0].lossStreak === 0 && week[0].afterLoss === false, 'derive: first trade of the day has nothing before it');
must(week[3].tradeNo === 1 && week[3].dayRun === 0, 'derive: the day state resets on a new day');

// Not enough trades: say so, rank nothing.
must(leakFinder({ which: 'sample' }).enough === false, 'leakFinder: 10 trades is not enough');

// The practice quarter has a planted leak: the 4th trade of the day onward.
const q = leakFinder({ which: 'quarter' });
must(q.tradesUsed === 197, 'practice quarter has 197 trades');
must(q.leaks[0]?.id === 'trade_no:4th-6th' && q.leaks[0].confidence === 'solid' && q.leaks[0].netR < -20, 'leakFinder: 4th-6th trade of the day is the top leak, clear gap');
const rows = derive(tradeRows('quarter').trades);
const byId = new Map(rows.map(r => [r.id, r]));
// No trade may be counted twice in the headline cost: the cost of each leak is its net R on the trades not already taken.
let cost = 0, taken = new Set();
for (const l of q.leaks) { const fresh = l.tradeIds.filter(id => !taken.has(id)); cost += -fresh.reduce((a, id) => a + byId.get(id).r, 0); l.tradeIds.forEach(id => taken.add(id)); }
must(near(Math.round(cost * 100) / 100, q.totalCostR, 0.05), 'leakFinder: total cost counts each trade once (' + q.totalCostR + 'R)');
must(q.leaks.every(l => l.netR < 0), 'leakFinder: a leak is never in profit over the whole journal');
must(q.leaks.every(l => l.trades >= 20), 'leakFinder: every leak has at least 20 trades');

// Breadth: 307 of 500 above the 200-day is 61.4%; last row 2026-12-01, today 2026-12-03 is 2 days old, not stale.
const row = (d, m8) => ({ date: d, idx200: 0.614, ma200: 0.609, ma8: m8, above200: 307, elig200: 500, above50: 319, elig50: 502 });
const b = readBreadth([row('2026-11-24', 0.57), row('2026-11-25', 0.57), row('2026-11-26', 0.58), row('2026-11-27', 0.58), row('2026-11-30', 0.585), row('2026-12-01', 0.593)], '2026-12-03');
must(b.pctAbove200 === 61.4 && b.daysOld === 2 && b.stale === false && b.ma8BelowMa200 === true && b.ma8Direction === 'rising', 'readBreadth: 61.4% above the 200-day, 2 days old, 8-day below 200-day and rising');
must(readBreadth([row('2026-11-20', 0.59)], '2026-12-03').stale === true, 'readBreadth: 13 days old is stale');

// Futures: the same answers the MCP self-test checks, without starting a server.
must(sizeFutures({ symbol: 'ES', entry: 5000, stop: 4990, account: 10000, riskPct: 1 }).contracts === 0, 'ES at $10k and 1% is 0 contracts');
must(sizeFutures({ symbol: 'MES', entry: 5000, stop: 4990, account: 10000, riskPct: 1 }).contracts === 2, 'MES sizes to 2');
must(resolveSymbol('E6') === '6E' && resolveSymbol('/ESZ6') === 'ES', 'symbol aliases: E6 -> 6E, /ESZ6 -> ES');
let threw = false; try { sizeFutures({ symbol: 'ES', entry: 5000, stop: 5000, account: 10000, riskPct: 1 }); } catch { threw = true; }
must(threw, 'a stop on the entry price is refused');

if (bad) { console.log(`\n${bad} check(s) failed`); process.exit(1); }
console.log('\nall unit checks passed');
