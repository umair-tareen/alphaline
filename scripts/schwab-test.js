// Checks for the Schwab trade-history feeder. No network and no real login: fetch is replaced, and everything writes to a temp folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'alphaline-schwab-'));
process.env.ALPHALINE_DATA = TMP;
const S = await import('../lib/schwab-trader.js');
const { buildRoundTrips } = await import('../lib/roundtrips.js');
const { previewImport, commitImport } = await import('../lib/importer.js');
const { loadSample } = await import('../lib/schwab-import.js');
const { journalRows } = await import('../lib/journal.js');
const { ROOT } = await import('../lib/config.js');

let bad = 0;
const must = (ok, msg) => { console.log((ok ? 'ok     ' : 'FAILED ') + msg); if (!ok) bad++; };

// ---------- read-only: no way to place an order ----------
const calls = [];
const realFetch = globalThis.fetch;
const secrets = { schwabTrader: { appKey: 'k', appSecret: 's' } };
fs.mkdirSync(path.join(TMP, 'secrets'), { recursive: true });
fs.writeFileSync(path.join(TMP, 'secrets', 'schwab-trader-token.json'), JSON.stringify({ access_token: 'T', refresh_token: 'R', expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_expires_at: Math.floor(Date.now() / 1000) + 86400 }));
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url)); calls.push({ method: opts.method || 'GET', path: u.pathname, q: Object.fromEntries(u.searchParams) });
  if (u.pathname.endsWith('/accountNumbers')) return new Response(JSON.stringify([{ accountNumber: '12345678', hashValue: 'HASHA' }, { accountNumber: '87654321', hashValue: 'HASHB' }]), { status: 200 });
  if (u.pathname.endsWith('/transactions')) return new Response(fs.readFileSync(path.join(ROOT, 'kit', 'sample-schwab-transactions.json'), 'utf8'), { status: 200 });
  return new Response('nope', { status: 404 });
};
for (const p of ['/trader/v1/accounts/HASHA/orders', '/trader/v1/orders', '/trader/v1/accounts/HASHA/previewOrder', '/trader/v1/accounts', '/marketdata/v1/quotes', '/trader/v1/accounts/HA/SH/transactions']) {
  let msg = ''; try { await S.traderGet(secrets, p); } catch (e) { msg = e.message; }
  must(/only reads/.test(msg), `${p} is refused before any request`);
}
must(calls.length === 0, 'no request was made for any refused path');
{
  const lib = fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).filter(f => f.endsWith('.js'));
  const hits = lib.filter(f => /\/orders|previewOrder|method:\s*['"](POST|PUT|PATCH|DELETE)/i.test(fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8').replace(/\/\/.*$/gm, '')) && !/schwab-auth/.test(f));
  must(hits.length === 0, 'no order or write request appears anywhere in lib/ (the login token exchange is the only POST)' + (hits.length ? ' ' + hits.join() : ''));
}

// ---------- accounts and dates ----------
const accts = await S.listAccounts(secrets);
must(accts.length === 2 && accts[0].label === '…5678' && JSON.stringify(S.publicAccounts(accts)).indexOf('HASH') < 0, 'accounts show only the last four digits; the hash never leaves the feeder');
must(S.pickAccount(accts, '2').label === '…4321' && S.pickAccount(accts, '5678').id === 1, 'an account can be chosen by number or by its last four digits');
{
  let m = ''; try { S.pickAccount(accts, null); } catch (e) { m = e.message; }
  must(/Say which one/.test(m), 'with two accounts, not choosing is an error, not a guess');
  m = ''; try { S.pickAccount(accts, '99'); } catch (e) { m = e.message; }
  must(/No Schwab account matches/.test(m), 'an unknown account is refused');
}
{
  const w = S.windows('2025-01-01', '2026-08-31');
  must(w.length === 2 && w[0].from === '2025-01-01' && w[1].from === '2025-12-27' && w[1].to === '2026-08-31', 'a range longer than a year is split into windows under 360 days with no gap');
  must(S.windows('2026-08-24', '2026-08-24').length === 1, 'one day is one window');
  let m = ''; try { S.windows('2026-09-01', '2026-08-01'); } catch (e) { m = e.message; }
  must(/after the end/.test(m), 'a start after the end is refused');
  const x = S.windows('2026-08-24', '2026-08-24')[0];
  must(new Date(x.startDate) <= new Date('2026-08-24T04:00:00Z') && new Date(x.endDate) >= new Date('2026-08-25T03:59:00Z'), 'the window covers the whole New York day');
}
{
  const txns = await S.fetchTransactions(secrets, accts[0], '2025-01-01', '2026-08-31');
  const gets = calls.filter(c => c.path.endsWith('/transactions'));
  must(calls.every(c => c.method === 'GET') && gets.length === 2 && gets.every(c => c.q.types === 'TRADE' && c.path.includes('HASHA')), 'only GET requests, asking for trades only, on the chosen account');
  must(txns.length === 36, 'a transaction that appears in two windows is counted once');
}

// ---------- transactions to fills ----------
const sample = loadSample();
must(sample.fills.length === 29 && sample.fills.filter(f => f.kind === 'future').length === 5 && sample.fills.filter(f => f.kind === 'option').length === 7 && sample.skipped.options === 1 && sample.skipped.futures === 1 && sample.skipped.other === 1 && sample.unreadable.length === 0, 'sample: 17 share, 5 futures and 7 option fills (a vertical is ONE fill from two legs); the 4-leg condor, the contract not in the table and an INVALID transaction are counted, not dropped');
must(sample.fills.find(f => f.ref === '4001').time === '09:33:05' && sample.fills.find(f => f.ref === '4001').date === '2026-08-24', 'UTC times become New York times (13:33:05Z is 09:33:05 ET)');
must(sample.fills.find(f => f.ref === '4001').fees === 0.7 && sample.fills.find(f => f.ref === '4012').effect === null && sample.fills.find(f => f.ref === '4001').effect === 'OPENING', 'fees come from the currency item; AUTOMATIC means no information');
{
  const t = S.transactionsToFills([{ activityId: 1, time: 'garbage', type: 'TRADE', status: 'VALID', transferItems: [{ instrument: { assetType: 'EQUITY', symbol: 'A' }, amount: 1, price: 1 }] }, { activityId: 2, time: '2026-08-24T13:33:05+0000', type: 'TRADE', status: 'VALID', transferItems: [] }, { activityId: 3, time: '2026-08-24T13:33:05+0000', type: 'DIVIDEND_OR_INTEREST', transferItems: [] }]);
  must(t.fills.length === 0 && t.unreadable.length === 2, 'unreadable transactions are reported, a non-trade is ignored, nothing is guessed');
}


// ---------- futures from Schwab ----------
{
  const fut = sample.fills.filter(f => f.kind === 'future');
  const by = id => sample.fills.find(f => f.ref === String(id));
  must(by(5001).symbol === 'MESU26' && by(5001).multiplier === 5 && by(5001).micro && by(5003).symbol === 'NQU26' && by(5003).multiplier === 20, 'the /MESU26:XCME and /NQU26:XCME symbols become MESU26 (x5, micro) and NQU26 (x20)');
  must(by(5001).date === '2026-08-24' && by(5001).time === '18:05:10' && by(5001).sessionDate === '2026-08-25', 'the Monday evening fill keeps its real clock (18:05:10 on the 24th) and takes the 25th as its session');
  must(by(5003).sessionDate === '2026-08-25' && by(5006).sessionDate === '2026-08-25', 'tradeDate gives the same session whether Schwab writes midnight in UTC (NQ) or in New York (MES, gold)');
  must(sample.skipped.examples.some(x => /XYZ9/.test(x)) && !fut.some(f => /XYZ9/.test(f.symbol)), 'a contract not in the table is skipped by name');
  const far = S.transactionsToFills([{ activityId: 9, time: '2026-08-24T14:00:00+0000', type: 'TRADE', status: 'VALID', tradeDate: '2026-10-30T00:00:00+0000', transferItems: [{ instrument: { assetType: 'FUTURE', symbol: '/ESU26:XCME' }, amount: 1, price: 5000 }] }]);
  must(far.fills[0].sessionDate === '2026-08-24', 'a tradeDate months away from the fill is ignored and the clock date used');
  // both routes, same trades
  const { parseThinkorswim } = await import('../lib/statements.js');
  const viaFile = previewImport({ parsed: { format: 'thinkorswim', ...parseThinkorswim(fs.readFileSync(path.join(ROOT, 'kit', 'sample-thinkorswim.csv'), 'utf8')) }, riskDollars: 100, includeUnsure: true });
  const viaSchwab = previewImport({ parsed: sample, riskDollars: 100 });
  const sig = pv => pv.items.map(i => `${i.row.date} ${i.row.symbol} ${i.row.side} ${i.row.shares} ${i.row.result_r}`).join('|');
  must(sig(viaFile) === sig(viaSchwab), 'the thinkorswim file and the Schwab history give exactly the same trades, dates and R');
}

// ---------- options from Schwab ----------
{
  const by = sym => sample.fills.find(f => f.symbol === sym);
  const v = by('SPY 28AUG26 645/650C'), q = by('QQQ 28AUG26 505/500P'), n = by('NVDA 28AUG26 180C');
  must(sample.fills.filter(f => f.symbol === 'SPY 28AUG26 645/650C').length === 2 && v.optionKind === 'vertical' && v.price === 1.2 && v.fees === 1.3 && v.multiplier === 100 && v.effect === 'OPENING', 'two single-leg transactions of one order in one second become ONE vertical fill at the net price (3.40 - 2.20 = 1.20), fees from both legs (1.30)');
  must(q.side === 'sell' && q.price === 1.2 && n.optionKind === 'single' && n.qty === 2 && n.side === 'buy', 'a credit put spread is a sold unit at 1.20 (2.30 - 1.10); a single leg stays a single trade');
  must(!sample.fills.some(f => /630|660/.test(f.symbol)) && sample.skipped.examples.some(x => /4-leg/.test(x)), 'the 4-leg condor is counted and named, and none of its legs becomes a trade');
  const L = (id, oid, sec, occ, amount, price, extra = {}) => ({ activityId: id, orderId: oid, time: `2026-08-24T14:00:${sec}+0000`, type: 'TRADE', status: 'VALID', transferItems: [{ instrument: { assetType: 'OPTION', symbol: occ }, amount, price, positionEffect: 'OPENING' }, { instrument: { assetType: 'CURRENCY', symbol: 'CURRENCY_USD' }, amount: 0, cost: -0.65 }], ...extra });
  const three = S.transactionsToFills([L(1, 7, '00', 'SPY   260828C00640000', 1, 5), L(2, 7, '00', 'SPY   260828C00645000', -2, 3), L(3, 7, '00', 'SPY   260828C00650000', 1, 2)]);
  const diffExp = S.transactionsToFills([L(4, 8, '00', 'SPY   260828C00645000', 1, 3), L(5, 8, '00', 'SPY   260904C00645000', -1, 4)]);
  const ratio = S.transactionsToFills([L(6, 9, '00', 'SPY   260828C00645000', 2, 3), L(7, 9, '00', 'SPY   260828C00650000', -1, 2)]);
  const apart = S.transactionsToFills([L(8, 10, '00', 'SPY   260828C00645000', 1, 3), L(9, 11, '00', 'SPY   260828C00650000', -1, 2)]);
  const noOrder = S.transactionsToFills([L(10, undefined, '00', 'SPY   260828C00645000', 1, 3), L(11, undefined, '00', 'SPY   260828C00650000', -1, 2)]);
  must(three.fills.length === 0 && three.skipped.options === 1 && diffExp.fills.length === 0 && diffExp.skipped.options === 1 && ratio.fills.length === 0 && ratio.skipped.options === 1, 'a 3-leg order, a calendar-like pair and a ratio pair are skipped as ONE line each, never imported leg by leg');
  must(apart.fills.length === 2 && apart.fills.every(f => f.optionKind === 'single') && noOrder.fills.length === 2, 'legs of different orders, or with no order id, are never paired');
  const fields = S.transactionsToFills([{ activityId: 12, orderId: 12, time: '2026-08-24T14:00:00+0000', type: 'TRADE', status: 'VALID', transferItems: [{ instrument: { assetType: 'OPTION', symbol: 'weird', underlyingSymbol: '$SPX', putCall: 'PUT', strikePrice: 5100, expirationDate: '2026-08-28T20:00:00+0000' }, amount: 1, price: 4 }] }]);
  const noInfo = S.transactionsToFills([{ activityId: 13, orderId: 13, time: '2026-08-24T14:00:00+0000', type: 'TRADE', status: 'VALID', transferItems: [{ instrument: { assetType: 'OPTION', symbol: 'weird' }, amount: 1, price: 4 }] }]);
  must(fields.fills[0].symbol === 'SPX 28AUG26 5100P' && noInfo.fills.length === 0 && noInfo.skipped.options === 1, 'without an OCC symbol the contract fields are used; with neither, the leg is skipped and counted');
  const { expired } = { expired: previewImport({ parsed: sample, riskDollars: 100 }) };
  const iw = expired.items.find(i => i.row.symbol === 'IWM 24AUG26 220C');
  must(iw.flags.join() === 'expired' && !iw.willAdd && iw.row.result_r === -1.01 && sample.asOf === '2026-08-25', 'the 0DTE call is inferred expired against the end date (25 Aug), held back, exit $0, -1.01R');
  const later = previewImport({ parsed: { ...sample, asOf: '2026-08-24' }, riskDollars: 100 });
  must(!later.items.some(i => i.row.symbol === 'IWM 24AUG26 220C') && later.open.some(o => o.symbol === 'IWM 24AUG26 220C'), 'with the end date on the expiry day itself it is still open, not expired');
}

// ---------- engine with open/close flags ----------
{
  const f = (time, side, qty, price, effect) => ({ date: '2026-08-24', time, symbol: 'Q', side, qty, price, fees: 0, effect });
  const a = buildRoundTrips([f('09:30:00', 'sell', 100, 10, 'CLOSING'), f('10:00:00', 'buy', 50, 10, 'OPENING'), f('10:10:00', 'sell', 50, 11, 'CLOSING')]);
  must(a.orphans.length === 1 && a.orphans[0].qty === 100 && a.trips.length === 1 && a.trips[0].side === 'long' && a.trips[0].net === 50, 'a CLOSING sale with nothing open is an orphan, not a short; the later trade is clean');
  const b = buildRoundTrips([f('09:30:00', 'sell', 100, 10, 'OPENING'), f('09:40:00', 'buy', 100, 9, 'CLOSING')]);
  must(b.trips.length === 1 && b.trips[0].side === 'short' && b.trips[0].mayBeExistingHolding === false && b.orphans.length === 0, 'an OPENING sale is a confirmed short, not held back');
  const c = buildRoundTrips([f('09:30:00', 'sell', 100, 10, null), f('09:40:00', 'buy', 100, 9, null)]);
  must(c.trips[0].mayBeExistingHolding === true, 'with no flag the old rule still applies (a bare sale is held back)');
}

// ---------- the whole thing, with the same answers as the thinkorswim sample ----------
{
  const p = previewImport({ parsed: sample, riskDollars: 100 });
  must(p.source === 'schwab' && p.tradesFound === 13 && p.willAdd === 12 && p.heldBack === 1 && p.netDollars === 1472.62 && p.orphans === 1, 'preview: the same 13 trades and net $1,472.62 as the file route; the opening flag confirms every short, so only the expired IWM call is held back; 1 orphan reported');
  must(p.open.map(o => o.symbol).join() === 'QQQ,GCZ26' && p.warnings.some(w => /XOM/.test(w) && /before this period/.test(w)), 'preview: QQQ open, XOM sale explained');
  let err = ''; try { commitImport({ parsed: sample }); } catch (e) { err = e.message; }
  must(/Confirm what 1R is/.test(err), 'commit still needs 1R from the trader');
  const c = commitImport({ parsed: sample, riskDollars: 100 });
  const rows = journalRows('mine');
  must(c.added === 12 && rows.length === 12 && rows.every(r => /source schwab/.test(r.notes) && /^\[imported:/.test(r.notes)), 'commit adds 12 rows, each marked imported with its source');
  must(commitImport({ parsed: loadSample(), riskDollars: 100 }).added === 0, 'running the same pull again adds nothing');
}

// ---------- errors are plain ----------
{
  globalThis.fetch = async () => new Response('{"message":"x"}', { status: 401 });
  let m = ''; try { await S.listAccounts(secrets); } catch (e) { m = e.message; }
  must(/schwab-trader-login/.test(m), 'a 401 tells the trader which command to run');
  globalThis.fetch = async () => new Response('{}', { status: 403 });
  m = ''; try { await S.listAccounts(secrets); } catch (e) { m = e.message; }
  must(/403/.test(m) && /approved/.test(m), 'a 403 says the app may not be approved yet');
  globalThis.fetch = realFetch;
  m = ''; try { await S.listAccounts({}); } catch (e) { m = e.message; }
  must(/config\.local\.json/.test(m) && !/undefined/.test(m), 'no keys configured: says where to put them');
}

fs.rmSync(TMP, { recursive: true, force: true });
if (bad) { console.log(`\n${bad} check(s) failed`); process.exit(1); }
console.log('\nall schwab checks passed');
