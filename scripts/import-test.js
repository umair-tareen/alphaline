// Known-answer checks for the round-trip engine and the statement import. Every check that writes does so in a temp folder:
// ALPHALINE_DATA is set before anything else loads, so a real data/journal.csv is never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'alphaline-import-'));
process.env.ALPHALINE_DATA = TMP;
const { buildRoundTrips, sortFills } = await import('../lib/roundtrips.js');
const { parseThinkorswim, parseGeneric, parseStatement, toNewYork, money, normalizeDate } = await import('../lib/statements.js');
const { previewImport, commitImport, readStatementFile } = await import('../lib/importer.js');
const { journalRows, JOURNAL, tradeRows } = await import('../lib/journal.js');
const { weeklyDigest } = await import('../lib/digest.js');
const { leakFinder, derive, findLeaks } = await import('../lib/leaks.js');
const { ROOT, DATA } = await import('../lib/config.js');

let bad = 0;
const must = (ok, msg) => { console.log((ok ? 'ok     ' : 'FAILED ') + msg); if (!ok) bad++; };
const near = (a, b, e = 0.006) => Math.abs(a - b) <= e;
const text = fs.readFileSync(path.join(ROOT, 'kit', 'sample-thinkorswim.csv'), 'utf8');
const resetJournal = () => { for (const f of fs.readdirSync(TMP)) if (/^journal/.test(f)) fs.rmSync(path.join(TMP, f)); };

must(DATA === TMP, 'tests run in a temp data folder, not the real one');

// ---------- engine, on hand-made fills ----------
const F = (date, time, symbol, side, qty, price, fees = 0, ref) => ({ date, time, symbol, side, qty, price, fees, ref });
{
  // Scale in 200@176.40 + 100@176.15, out 300@177.35. Gross 53205 - 52895 = 310.00, fees 2.10, net 307.90.
  const { trips } = buildRoundTrips([F('2026-08-24', '09:33:05', 'NVDA', 'buy', 200, 176.40, 0.70), F('2026-08-24', '09:36:41', 'NVDA', 'buy', 100, 176.15, 0.35), F('2026-08-24', '10:02:19', 'NVDA', 'sell', 300, 177.35, 1.05)]);
  const t = trips[0];
  must(trips.length === 1 && t.shares === 300 && near(t.entry, 176.316667, 1e-6) && t.exit === 177.35 && t.gross === 310 && t.fees === 2.1 && t.net === 307.9 && t.scaledIn, 'scale-in: 300 shares, average entry 176.3167, gross 310.00, fees 2.10, net 307.90');
}
{
  // Partial exits: 150@334.20 in, 75@336.10 and 75@335.40 out. Average exit 335.75, gross 232.50.
  const { trips } = buildRoundTrips([F('2026-08-24', '09:47:52', 'TSLA', 'buy', 150, 334.20, 0.55), F('2026-08-24', '10:15:08', 'TSLA', 'sell', 75, 336.10, 0.30), F('2026-08-24', '10:31:44', 'TSLA', 'sell', 75, 335.40, 0.30)]);
  must(trips.length === 1 && trips[0].exit === 335.75 && trips[0].gross === 232.5 && trips[0].net === 231.35 && trips[0].partialExits, 'partial exits: average exit 335.75, gross 232.50, net 231.35');
}
{
  // Short: sell 400@167.80, cover 400@167.15. Gross 260.00.
  const { trips } = buildRoundTrips([F('2026-08-24', '10:58:33', 'AMD', 'sell', 400, 167.80, 1.40), F('2026-08-24', '11:20:10', 'AMD', 'buy', 400, 167.15, 1.40)]);
  must(trips[0].side === 'short' && trips[0].gross === 260 && trips[0].net === 257.2 && trips[0].mayBeExistingHolding === true, 'short: gross 260.00, net 257.20, flagged as possibly an old holding (it opens the file)');
}
{
  // Reversal: long 100@231.00, one SELL of 250@232.00 closes the 100 and opens a 150 short, then cover 150@231.40.
  // Trip 1: gross 100, fees 0.35 + 0.88*(100/250) = 0.702, net 99.30. Trip 2: gross 150*0.60 = 90, fees 0.88*(150/250) + 0.52 = 1.048, net 88.95.
  const { trips, open } = buildRoundTrips([F('2026-08-24', '14:00:00', 'AAPL', 'buy', 100, 231.00, 0.35), F('2026-08-24', '14:10:00', 'AAPL', 'sell', 250, 232.00, 0.88), F('2026-08-24', '14:25:00', 'AAPL', 'buy', 150, 231.40, 0.52)]);
  must(trips.length === 2 && open.length === 0, 'reversal: one fill that crosses zero makes two trades');
  must(trips[0].side === 'long' && trips[0].shares === 100 && trips[0].gross === 100 && trips[0].fees === 0.7 && trips[0].net === 99.3, 'reversal: the long part is 100 shares, net 99.30 (fee split 0.702)');
  must(trips[1].side === 'short' && trips[1].shares === 150 && trips[1].gross === 90 && trips[1].fees === 1.05 && trips[1].net === 88.95 && trips[1].mayBeExistingHolding === false, 'reversal: the short part is 150 shares, net 88.95 (fee split 1.048), not flagged');
}
{
  const { trips, open } = buildRoundTrips([F('2026-08-24', '14:30:00', 'QQQ', 'buy', 50, 510, 0.2)]);
  must(trips.length === 0 && open.length === 1 && open[0].qty === 50, 'open position at the end is reported, not turned into a trade');
}
{
  // Same-second ties: order by ref, then file order. A sale that comes first in the file but has the higher ref still goes second.
  const s = sortFills([F('2026-08-24', '10:00:00', 'X', 'sell', 10, 5, 0, '9'), F('2026-08-24', '10:00:00', 'X', 'buy', 10, 5, 0, '10'), F('2026-08-24', '09:59:59', 'X', 'buy', 10, 5, 0, '99')]);
  must(s.map(f => f.ref).join() === '99,9,10', 'ordering: time, then ref number (numeric), then file order');
}

// ---------- thinkorswim parsing, through the real parser ----------
const parsed = parseThinkorswim(text);
must(parsed.fills.length === 24 && parsed.fills.filter(f => f.kind === 'future').length === 5 && parsed.fills.filter(f => f.kind === 'option').length === 3 && parsed.skipped.options === 3 && parsed.skipped.futures === 1 && parsed.skipped.other === 0, 'thinkorswim: 16 share, 5 futures and 3 single-option fills read; the vertical (2 lines), the iron condor and the unknown contract are counted, not dropped; the futures line in Cash Balance is not counted twice');
must(!parsed.fills.some(f => f.symbol === 'MSFT' && f.price === 12.5), 'thinkorswim: balance and dividend rows are not read as trades');
{
  const messy = '\uFEFF' + text.replace(/\n/g, '\r\n').replace('-0.70,-35280.00', '(0.70),-35280.00').replace('8/24/26,09:36:41', '08/24/2026,09:36:41');
  const m = parseThinkorswim(messy);
  must(m.fills.length === 24 && m.fills.find(f => f.ref === '4001').fees === 0.7 && m.fills.find(f => f.ref === '4002').date === '2026-08-24', 'thinkorswim: BOM, CRLF, "(0.70)" fees, 4-digit years and comma-padded blank rows all read');
}
must(money('$1,234.56') === 1234.56 && money('(0.70)') === -0.7 && money('') === 0 && normalizeDate('8/4/26') === '2026-08-04', 'money and date helpers');
{
  let msg = ''; try { parseStatement('hello,world\n1,2\n'); } catch (e) { msg = e.message; }
  must(/Could not tell/.test(msg), 'an unknown file gives a plain explanation');
  msg = ''; try { parseThinkorswim('Account Statement\n\nProfits and Losses\nSymbol,P/L\nX,1\n'); } catch (e) { msg = e.message; }
  must(/Cash Balance/.test(msg), 'a statement without a Cash Balance section says what to export');
}

// ---------- time zones ----------
{
  const a = toNewYork('2026-08-24', '17:33:05', 'Asia/Dubai'), b = toNewYork('2026-08-25', '00:05:00', 'Asia/Dubai'), c = toNewYork('2026-08-24', '09:30:00', 'America/Chicago');
  must(a.date === '2026-08-24' && a.time === '09:33:05', 'time zone: 17:33 in Dubai is 09:33 in New York');
  must(b.date === '2026-08-24' && b.time === '16:05:00', 'time zone: 00:05 on the 25th in Dubai is still the 24th in New York (16:05)');
  must(c.date === '2026-08-24' && c.time === '10:30:00', 'time zone: 09:30 in Chicago is 10:30 in New York');
  const g = parseGeneric('date,time,symbol,side,quantity,price,fees\n2026-08-25,00:05:00,SPY,buy,10,100,0\n', { tz: 'Asia/Dubai' });
  must(g.fills[0].date === '2026-08-24', 'a late-night fill for a Dubai trader lands on the right New York day');
}

// ---------- preview, with 1R confirmed ----------
resetJournal();
const pv = previewImport({ text, riskDollars: 100 });
const byFut = sym => pv.items.find(i => i.row.symbol === sym);
must(pv.tradesFound === 11 && pv.fillsRead === 24 && pv.willAdd === 9 && pv.heldBack === 2 && pv.netDollars === 1337.82, 'preview: 11 trades, net $1,337.82 (1,321.72 + 117.40 NVDA call - 101.30 expired IWM call), 9 will be added; 2 held back (the NQ short, which Trade History does not cover, and the expired IWM call)');
must(pv.open.map(o => o.symbol).join() === 'QQQ,GCZ26' && pv.skipped.options === 3 && pv.skipped.futures === 1, 'preview: QQQ and the gold contract left open; the 3 spread lines and the unknown contract skipped and counted');
{
  const byS = Object.fromEntries(pv.items.map(i => [i.row.symbol + '-' + i.row.side, i]));
  must(byS['NVDA-long'].row.result_r === 3.08 && byS['TSLA-long'].row.result_r === 2.31 && byS['AMD-short'].row.result_r === 2.57 && byS['SPY-long'].row.result_r === -0.76 && byS['AAPL-long'].row.result_r === 0.99 && byS['AAPL-short'].row.result_r === 0.89 && byS['MSFT-long'].row.result_r === 2, 'preview: R values at 1R = $100 are 3.08, 2.31, 2.57, -0.76, 0.99, 0.89, 2');
  must(!byS['AMD-short'].flags.includes('check_short') && byS['AMD-short'].willAdd, 'preview: the AMD short is confirmed by Account Trade History (TO OPEN), so it is no longer held back');
  must(byS['MSFT-long'].row.date === '2026-08-25' && /held from 2026-08-24/.test(byS['MSFT-long'].row.notes), 'preview: an overnight trade is dated by its exit and says when it was opened');
  must(pv.items.slice(0, 8).map(i => i.row.symbol).join() === 'NVDA,TSLA,IWM 24AUG26 220C,NVDA 28AUG26 180C,AMD,SPY,AAPL,AAPL', 'preview: trades come out in entry order within a day, shares and options together');
}
must(previewImport({ text, riskDollars: 200 }).items[0].row.result_r === 1.54 && previewImport({ text }).oneR.source === 'config default' && previewImport({ text, riskDollars: 250 }).oneR.source === 'you', 'preview: 1R changes every R, and it says whether the figure came from the config default or from the trader');
must(!fs.existsSync(path.join(TMP, 'journal.backup-x')) && journalRows('mine').length === 0, 'preview writes nothing to the journal');

// ---------- commit ----------
{
  let err = ''; try { commitImport({ text }); } catch (e) { err = e.message; }
  must(/Confirm what 1R is/.test(err) && journalRows('mine').length === 0, 'commit is refused until the trader gives 1R in dollars');
}
const c1 = commitImport({ text, riskDollars: 100 });
must(c1.added === 9 && journalRows('mine').length === 9, 'commit adds the 9 trades that are not held back');
must(journalRows('mine').map(r => r.symbol).join() === 'NVDA,TSLA,NVDA 28AUG26 180C,AMD,SPY,AAPL,AAPL,MSFT,MESU26', 'journal rows are in entry order');
{
  const r = journalRows('mine')[0];
  must(r.stop === '' && r.setup === '' && r.rule_followed === '' && r.emotion === '' && /^\[imported:NVDA:/.test(r.notes), 'unknown fields stay blank; the row carries its import marker');
}
const c2 = commitImport({ text, riskDollars: 100 });
must(c2.added === 0 && journalRows('mine').length === 9, 're-importing the same statement adds zero rows');
{
  // The trader edits a row's notes, deleting the marker. The day-and-symbol check still stops a second copy.
  const lines = fs.readFileSync(JOURNAL, 'utf8').split('\n').map(l => l.replace(/\[imported:NVDA[^\]]*\]\. ?/, 'my own note. '));
  fs.writeFileSync(JOURNAL, lines.join('\n'));
  const again = previewImport({ text, riskDollars: 100 });
  const nv = again.items.find(i => i.row.symbol === 'NVDA');
  must(!nv.willAdd && (nv.flags.includes('overlap') || nv.flags.includes('duplicate')), 'editing the notes does not let the same trade in twice');
}
{
  // A re-export with overlapping dates: the new file has the same day plus one more trade. Only the new one is added.
  const more = text.replace('\n,,,,,,,,\n', '\n8/26/26,10:00:00,TRD,="5001",BOT +10 IWM @220.00,,-0.10,-2200.00,0\n8/26/26,10:20:00,TRD,="5002",SOLD -10 IWM @221.00,,-0.10,2210.00,0\n,,,,,,,,\n');
  const c3 = commitImport({ text: more, riskDollars: 100 });
  must(c3.added === 1 && journalRows('mine').at(-1).symbol === 'IWM', 'an overlapping re-export adds only the new trade');
}
{
  const bk = fs.readdirSync(TMP).filter(f => /^journal\.backup-/.test(f));
  must(bk.length >= 1 && fs.readFileSync(path.join(TMP, bk[0]), 'utf8').startsWith('date,symbol,side'), 'the journal is backed up before every write');
}

// ---------- overlap with hand-logged trades, and held-back shorts ----------
resetJournal();
fs.writeFileSync(JOURNAL, 'date,symbol,side,entry,exit,shares,stop,result_r,setup,rule_followed,emotion,notes\n2026-08-24,SPY,long,644.90,644.15,100,643.90,-0.8,pullback,yes,calm,logged by hand\n');
{
  const p = previewImport({ text, riskDollars: 100 });
  const spy = p.items.find(i => i.row.symbol === 'SPY');
  must(spy.flags.includes('overlap') && !spy.willAdd && p.warnings.some(w => /already have in your journal/.test(w)), 'a trade on a day and symbol already logged by hand is held back with a warning');
  const c = commitImport({ text, riskDollars: 100, includeOverlaps: true, includeUnsure: true, includeExpired: true });
  must(c.added === 11 && journalRows('mine').length === 12, 'with every box ticked the held-back trades are added (all 11 trades, including the SPY you also logged by hand, plus your own row)');
}
{
  const startsMid = 'date,time,symbol,side,quantity,price,fees\n2026-08-24,09:40:00,ABC,sell,100,50,0\n2026-08-24,10:10:00,ABC,buy,100,49,0\n';
  const p = previewImport({ text: startsMid, riskDollars: 100 });
  must(p.items[0].flags.includes('check_short') && p.willAdd === 0 && p.warnings.some(w => /sale/.test(w) && /export from before/.test(w)), 'a file that opens with a sale is held back and the preview says why');
}

// ---------- an all-imported journal does not manufacture mistakes ----------
resetJournal();
commitImport({ text, riskDollars: 100, includeUnsure: true, includeExpired: true });
{
  const d = weeklyDigest({ which: 'mine', asOf: '2026-08-25' });
  const ids = d.mistakes.map(m => m.id);
  must(!ids.includes('no_stop') && !ids.includes('no_setup') && !ids.includes('oversize') && !ids.includes('rule_break'), 'digest: imported trades are never tagged no stop, no setup, oversize or rule break');
  must(!d.bySetup.some(g => g.name === '(blank)') && !d.byEmotion.some(g => g.name === '(blank)') && d.notes.some(n => /Imported trades have no stop/.test(n)), 'digest: no "(blank)" groups, and a note explains the gap');
  const rows = derive(tradeRows('mine').trades);
  must(rows.length === 11 && rows.every(r => r.imported), 'the journal reads back all 11 trades (shares, futures and options, one of them expired) as imported');
}


// ---------- futures ----------
{
  const { futuresContract } = await import('../lib/futures.js');
  const { sessionOr } = await import('../lib/statements.js');
  const nq = futuresContract('/NQU26:XCME'), mes = futuresContract('MESU26'), es = futuresContract('/ES');
  must(nq.contract === 'NQU26' && nq.multiplier === 20 && !nq.micro && mes.multiplier === 5 && mes.micro && es.contract === 'ES' && es.multiplier === 50, 'futures contracts: the exchange suffix is stripped, the full contract is kept, the multiplier comes from the table');
  let m = ''; try { futuresContract('/XYZ9'); } catch (e) { m = e.message; }
  must(/Unknown futures symbol/.test(m), 'an unknown contract is an error, never a guessed multiplier');
  must(sessionOr('2026-08-25', '2026-08-24') === '2026-08-25' && sessionOr('2026-09-25', '2026-08-24') === '2026-08-24' && sessionOr(null, '2026-08-24') === '2026-08-24', 'a session date a day away is used; one a month away is ignored as a misread');

  const F2 = (date, time, side, qty, price, extra = {}) => ({ date, time, symbol: 'MESU26', side, qty, price, fees: 0, multiplier: 5, kind: 'future', ...extra });
  // Monday evening fill belongs to Tuesday's session. Ordering uses the real clock, so Tuesday 09:50 still comes AFTER Monday 18:05.
  const e = buildRoundTrips([F2('2026-08-25', '09:50:30', 'sell', 2, 5102.5, { sessionDate: '2026-08-25' }), F2('2026-08-24', '18:05:10', 'buy', 2, 5100, { sessionDate: '2026-08-25' })]);
  must(e.trips.length === 1 && e.trips[0].side === 'long' && e.trips[0].gross === 25 && e.trips[0].openedAt === '2026-08-24T18:05:10' && e.trips[0].closedSession === '2026-08-25' && e.trips[0].openedSession === '2026-08-25', 'engine: 2 MES from 5100.00 to 5102.50 is 2 x 2.5 x $5 = $25.00, ordered by the real clock, dated by the session');

  must(byFut('MESU26').row.date === '2026-08-25' && byFut('MESU26').row.shares === '2' && byFut('MESU26').row.result_r === 0.23 && byFut('MESU26').netDollars === 22.52 && !/held from/.test(byFut('MESU26').row.notes) && /futures, 2 contracts, \$5 per point/.test(byFut('MESU26').row.notes), 'MES: journal date is the session (8/25) though it was bought the evening before; net 25.00 - 2.48 fees = 22.52, R 0.23; not shown as an overnight hold');
  must(byFut('NQU26').row.side === 'short' && byFut('NQU26').netDollars === 190.6 && byFut('NQU26').row.result_r === 1.91 && byFut('NQU26').flags.includes('check_short') && !byFut('NQU26').willAdd, 'NQ: (19500.00 - 19490.25) x $20 = 195.00 - 4.40 fees = 190.60; the :XCME suffix is gone; a short that opens the file is held back like any other');
  must(pv.skipped.examples.some(x => /XYZ9/.test(x) && /not in the table/.test(x)) && pv.warnings.some(w => /futures line/.test(w) && /XYZ9/.test(w)), 'the unknown contract is named in the preview, not just counted');
  must(pv.warnings.some(w => /Micro contract specs/.test(w)) && pv.warnings.some(w => /dollars-per-point/.test(w)), 'a micro in the batch brings the unverified-specs warning; any futures trade brings the "check one against your statement" warning');
  must(!previewImport({ text: text.replace(/\/MESU26/g, '/NQU26').replace('NQU26 @5100.00', 'NQU26 @5100.00'), riskDollars: 100 }).warnings.some(w => /Micro contract specs/.test(w)), 'no micro in the batch, no micro warning');

  // futures lines in Cash Balance with no Futures Statements section are counted and skipped, not guessed at
  const cashOnly = 'Cash Balance\nDATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE\n8/24/26,14:50:00,TRD,="4016",BOT +1 /ESU26 @5100.00,,-2.25,0.00,0\n';
  must(parseThinkorswim(cashOnly).skipped.futures === 1 && parseThinkorswim(cashOnly).fills.length === 0, 'a futures line in Cash Balance with no Futures Statements section is counted and skipped');

  // the generic CSV's multiplier column gives the same money without the thinkorswim layout
  const g = previewImport({ text: 'date,time,symbol,side,quantity,price,fees,multiplier\n2026-08-24,10:00:00,MESU26,buy,2,5100,0,5\n2026-08-24,10:30:00,MESU26,sell,2,5102.5,0,5\n', riskDollars: 100 });
  must(g.tradesFound === 1 && g.netDollars === 25 && g.items[0].row.result_r === 0.25, 'generic CSV with a multiplier column: 2 x 2.5 x 5 = $25.00, R 0.25');
}

// ---------- options (single contracts only) ----------
resetJournal(); // earlier checks committed some of these same trades; start clean so a duplicate is not mistaken for a result
{
  const { parseTosOption, parseOCC } = await import('../lib/options.js');
  const t = d => parseTosOption(d);
  must(t('BOT +2 TSLA 100 21 MAR 25 250 PUT @3.40').label === 'TSLA 21MAR25 250P' && t('SOLD -4 AMD 100 (Weeklys) 22 MAY 26 430 CALL @9.50 CBOE').qty === 4 && t('SOLD -4 AMD 100 (Weeklys) 22 MAY 26 430 CALL @9.50 CBOE').side === 'sell' && t('BOT +1 XYZ 10 21 MAR 25 250 CALL @.30').multiplier === 10, 'single options: label, quantity, side, an exchange name after the price, and the size printed on the line (10) is the multiplier');
  must(t('BOT +1 VERTICAL SPY 100 (Weeklys) 28 AUG 26 645/650 CALL @1.20 CBOE').unsupported === 'vertical' && t('BOT +1 IRON CONDOR SPY 100 28 AUG 26 630/635/655/660 PUT/CALL @1.10').unsupported === 'iron condor' && t('BOT +1 CALENDAR AAPL 100 13 MAR 26/27 FEB 26 230 PUT @3.25').unsupported === 'calendar' && t('BOT +200 NVDA @176.40') === null, 'verticals, condors and calendars are named and not read; a share line is not an option');
  must(JSON.stringify(parseOCC('SPY   260904C00645000')) === JSON.stringify({ underlying: 'SPY', expiry: '2026-09-04', strike: 645, type: 'CALL' }) && parseOCC('SPXW  260904P05100000').strike === 5100, 'OCC symbols are read (root, yymmdd, C or P, strike x 1000)');

  const O = (date, time, side, qty, price) => ({ date, time, symbol: 'IWM 24AUG26 220C', side, qty, price, fees: 0, multiplier: 100, kind: 'option', expiry: '2026-08-24' });
  const zero = buildRoundTrips([O('2026-08-24', '10:00:00', 'buy', 2, 0.5), O('2026-08-24', '10:30:00', 'sell', 2, 0)]);
  must(zero.trips.length === 0 && zero.warnings.some(w => /price 0/.test(w)), 'a parsed fill at price 0 is still refused; only the importer\'s own expiry close may be 0');
  const closed = buildRoundTrips([O('2026-08-24', '10:00:00', 'buy', 2, 2.5), O('2026-08-24', '11:05:00', 'sell', 2, 3.1)]);
  must(closed.trips.length === 1 && closed.trips[0].gross === 120 && closed.trips[0].multiplier === 100, 'a single call: 2 contracts from 2.50 to 3.10 is 0.60 x 2 x 100 = $120.00');

  // spreads are skipped and named, never imported leg by leg
  const spreadOnly = previewImport({ text: 'Account Statement for T (Cash) since 8/24/26 through 8/25/26\n\nCash Balance\nDATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE\n8/24/26,09:40:00,TRD,="1",BOT +1 VERTICAL SPY 100 (Weeklys) 28 AUG 26 645/650 CALL @1.20 CBOE,,-1.30,-120.00,0\n8/24/26,12:15:00,TRD,="2",SOLD -1 VERTICAL SPY 100 (Weeklys) 28 AUG 26 645/650 CALL @1.80 CBOE,,-1.30,180.00,0\n', riskDollars: 100 });
  must(spreadOnly.tradesFound === 0 && spreadOnly.skipped.options === 2 && spreadOnly.warnings.some(w => /only single options are read/.test(w)) && spreadOnly.skipped.examples.some(x => /vertical/.test(x)), 'a vertical opened and closed gives no trade at all: two lines skipped and named');
  must(!pv.items.some(i => /\//.test(i.row.symbol)) && pv.skipped.examples.some(x => /iron condor/.test(x)), 'in the sample statement no spread leg became a trade, and the condor is named');

  // the journal symbol is the contract, so an NVDA call never collides with NVDA shares logged the same day
  fs.writeFileSync(JOURNAL, 'date,symbol,side,entry,exit,shares,stop,result_r,setup,rule_followed,emotion,notes\n2026-08-24,NVDA,long,176.40,177.35,300,175.90,1.9,breakout,yes,calm,logged by hand\n');
  const col = previewImport({ text, riskDollars: 100 });
  must(col.items.find(i => i.row.symbol === 'NVDA').flags.includes('overlap') && !col.items.find(i => i.row.symbol === 'NVDA 28AUG26 180C').flags.includes('overlap') && col.items.find(i => i.row.symbol === 'NVDA 28AUG26 180C').willAdd, 'NVDA shares you logged by hand do not hold back the NVDA call: the journal symbol is the contract, not the underlying');
  resetJournal();

  // expiry: inferred only from the contract date and the end of the statement
  const base = 'Account Statement for T (Cash) since 8/24/26 through 8/25/26\n\nCash Balance\nDATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE\n';
  const line = (exp) => `8/24/26,10:00:00,TRD,="1",BOT +2 IWM 100 (Weeklys) ${exp} 220 CALL @.50 CBOE,,-1.30,-100.00,0\n`;
  const ex = previewImport({ text: base + line('24 AUG 26'), riskDollars: 100 }), exOn = previewImport({ text: base + line('25 AUG 26'), riskDollars: 100 }), exAfter = previewImport({ text: base + line('28 AUG 26'), riskDollars: 100 });
  must(ex.tradesFound === 1 && ex.items[0].flags.includes('expired') && !ex.items[0].willAdd && ex.expired === 1 && ex.items[0].row.exit === '0' && ex.items[0].row.date === '2026-08-24' && ex.items[0].row.result_r === -1.01, 'an option past its expiry with no closing trade is flagged expired, held back, exit $0, dated on the expiry day: 2 x 0.50 x 100 = -$100.00 less $1.30 fees = -1.01R');
  must(exOn.tradesFound === 0 && exOn.open.length === 1 && exAfter.tradesFound === 0 && exAfter.open.length === 1, 'expiry on the end date, or after it, is not expired: the position stays open');
  must(ex.warnings.some(w => /exit of \$0/.test(w) && /assigned, exercised/.test(w) && /cash-settled/.test(w)), 'the expired warning says $0 is assumed and not to add assigned, exercised or cash-settled options');
  const noEnd = previewImport({ text: (base + line('24 AUG 26')).replace('since 8/24/26 through 8/25/26', 'since 8/24/26'), riskDollars: 100 });
  must(noEnd.tradesFound === 0 && noEnd.open.length === 1 && noEnd.warnings.some(w => /end date of this statement could not be read/.test(w)), 'no readable end date: nothing is treated as expired, and the preview says why');
  const exOk = previewImport({ text: base + line('24 AUG 26'), riskDollars: 100, includeExpired: true });
  must(exOk.willAdd === 1 && /no closing trade in the statement/.test(exOk.items[0].row.notes) && /option, 2 contracts, x100/.test(exOk.items[0].row.notes), 'ticking the box adds it, and the row says it was assumed');
  const partial = base + line('24 AUG 26') + '8/24/26,10:30:00,TRD,="2",SOLD -1 IWM 100 (Weeklys) 24 AUG 26 220 CALL @.80 CBOE,,-0.65,80.00,0\n';
  const pp = previewImport({ text: partial, riskDollars: 100, includeExpired: true });
  must(pp.items[0].netDollars === -21.95 && /partial exits/.test(pp.items[0].row.notes) && pp.items[0].row.exit === '0.4', 'a partial close then expiry: 1 sold at .80 and 1 expired at 0 -> average exit 0.40, (0.40 - 0.50) x 2 x 100 = -20.00, less 1.95 fees (1.30 + 0.65) = -21.95');
  commitImport({ text: base + line('24 AUG 26'), riskDollars: 100, includeExpired: true });
  must(commitImport({ text: base + line('24 AUG 26'), riskDollars: 100, includeExpired: true }).added === 0, 'an expired trade that was added is a duplicate on re-import (its close is a fixed 16:00 on the expiry day)');
}

// ---------- open/close flags from Account Trade History ----------
resetJournal();
{
  const noHist = text.replace(/Account Trade History[\s\S]*?(?=Account Order History)/, '');
  const a = previewImport({ text: noHist, riskDollars: 100 }), b = previewImport({ text, riskDollars: 100 });
  const amd = r => r.items.find(i => i.row.symbol === 'AMD');
  must(noHist !== text && a.willAdd === 8 && a.heldBack === 3 && amd(a).flags.includes('check_short') && /Account Trade History section/.test(a.warnings.find(w => /look like shorts|looks like a short/.test(w))), 'without the Trade History section a short is held back as before, and the warning says to include the section');
  must(b.willAdd === 9 && !amd(b).flags.includes('check_short') && b.netDollars === a.netDollars && b.tradesFound === a.tradesFound, 'with it, the same trades and dollars; only the confirmed short is released');
  const ef = parseStatement(text).effects;
  must(ef.rows === 18 && ef.matched === 18 && ef.unmatchedFills === 1 && b.warnings.some(w => /matched 18 of 19 share and option fills/.test(w)), 'Trade History rows are matched to fills: 18 of 19 (the one with no row keeps no flag), and the preview says so');
  const base = 'Account Statement for T (Cash) since 8/24/26 through 8/25/26\n\nCash Balance\nDATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE\n';
  const hist = rows => '\nAccount Trade History\n,Exec Time,Spread,Side,Qty,Pos Effect,Symbol,Exp,Strike,Type,Price,Net Price,Order Type\n' + rows.join('\n') + '\n';
  const sellLine = '8/24/26,10:00:00,TRD,="1",SOLD -100 TSLA @300.00,,-1.00,30000.00,0\n8/24/26,11:00:00,TRD,="2",BOT +100 TSLA @290.00,,-1.00,-29000.00,0\n';
  const open = ',8/24/26 10:00:00,STOCK,SELL,-100,TO OPEN,TSLA,,,STOCK,300.00,300.00,LMT', close = ',8/24/26 11:00:00,STOCK,BUY,+100,TO CLOSE,TSLA,,,STOCK,290.00,290.00,LMT';
  const sh = previewImport({ text: base + sellLine + hist([open, close]), riskDollars: 100 });
  must(sh.tradesFound === 1 && sh.items[0].row.side === 'short' && sh.items[0].willAdd && sh.items[0].netDollars === 998 && sh.items[0].row.result_r === 9.98, 'a sale marked TO OPEN is a confirmed short: (300 - 290) x 100 = $1,000 less $2 fees, and it is added');
  const wrongPx = previewImport({ text: base + sellLine + hist([open.replace('300.00,300.00', '301.00,301.00'), close]), riskDollars: 100 });
  must(wrongPx.items[0].flags.includes('check_short') && !wrongPx.items[0].willAdd, 'a Trade History row whose price differs from the fill is not a match: the sale is held back as before, never guessed');
  const orphan = previewImport({ text: base + '8/24/26,11:00:00,TRD,="2",SOLD -100 TSLA @310.00,,-1.00,31000.00,0\n' + hist([',8/24/26 11:00:00,STOCK,SELL,-100,TO CLOSE,TSLA,,,STOCK,310.00,310.00,LMT']), riskDollars: 100 });
  must(orphan.tradesFound === 0 && orphan.orphans === 1, 'a sale marked TO CLOSE with nothing before it is an orphan (a holding from before this file), never a short');
  const spreadRow = previewImport({ text: base + sellLine + hist([open.replace('STOCK,SELL', 'VERTICAL,SELL'), close]), riskDollars: 100 });
  must(spreadRow.items[0].flags.includes('check_short'), 'a Trade History row for a spread is ignored');
  const two = '8/24/26,10:00:00,TRD,="1",SOLD -100 TSLA @300.00,,-0.50,30000.00,0\n8/24/26,10:00:00,TRD,="2",SOLD -100 TSLA @300.00,,-0.50,30000.00,0\n8/24/26,11:00:00,TRD,="3",BOT +200 TSLA @290.00,,-1.00,-58000.00,0\n';
  const split = previewImport({ text: base + two + hist([open, open, close.replace('+100', '+200')]), riskDollars: 100 });
  must(split.tradesFound === 1 && split.items[0].willAdd && +split.items[0].row.shares === 200, 'two identical fills in the same second use two Trade History rows, one each');
  const optHist = previewImport({ text: base + '8/24/26,10:00:00,TRD,="1",SOLD -2 NVDA 100 (Weeklys) 28 AUG 26 180 CALL @2.50 CBOE,,-1.30,500.00,0\n8/24/26,11:00:00,TRD,="2",BOT +2 NVDA 100 (Weeklys) 28 AUG 26 180 CALL @1.00 CBOE,,-1.30,-200.00,0\n' + hist([',8/24/26 10:00:00,SINGLE,SELL,-2,TO OPEN,NVDA,28 AUG 26,180,CALL,2.50,2.50,LMT', ',8/24/26 11:00:00,SINGLE,BUY,+2,TO CLOSE,NVDA,28 AUG 26,180,CALL,1.00,1.00,LMT']), riskDollars: 100 });
  must(optHist.tradesFound === 1 && optHist.items[0].row.side === 'short' && optHist.items[0].willAdd && optHist.items[0].netDollars === 297.4, 'a sold single option marked TO OPEN is added: (2.50 - 1.00) x 2 x 100 = $300 less $2.60 fees');
}

// ---------- cash cross-check, fee signs, reversals across two files ----------
resetJournal();
{
  const base = 'Account Statement for T (Cash) since 8/24/26 through 8/25/26\n\nCash Balance\nDATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE\n';
  const L = (t, ref, desc, fee, amt) => `8/24/26,${t},TRD,="${ref}",${desc},,${fee},${amt},0\n`;
  const full = previewImport({ text, riskDollars: 100 });
  must(full.cashCheck.checked === 19 && full.cashCheck.mismatched === 0, 'cash check: all 19 share and option lines of the sample agree with quantity x price x multiplier');
  const opt = (amt) => previewImport({ text: base + L('10:00:00', 1, 'BOT +2 IWM 100 (Weeklys) 28 AUG 26 220 CALL @.50 CBOE', '-1.30', amt), riskDollars: 100 });
  must(opt('-100.00').cashCheck.mismatched === 0 && opt('-101.30').cashCheck.mismatched === 0, 'cash check: accepted whether AMOUNT excludes or includes the fees');
  const bad = opt('-10.00');
  must(bad.cashCheck.mismatched === 1 && bad.warnings.some(w => /does not match quantity x price/.test(w) && /x 100 is -100.00/.test(w)), 'cash check: a wrong multiplier shows up as a warning with both figures');
  const rt = previewImport({ text: base + L('10:00:00', 1, 'BOT +100 TSLA @300.00', '-1.00', '-30000.00') + L('11:00:00', 2, 'SOLD -100 TSLA @301.00', '-1.00', '30100.00'), riskDollars: 100 });
  must(rt.items[0].netDollars === 98, 'fee signs: thinkorswim writes fees as negatives; they are subtracted (100 - 2 = 98), never added');

  const a = L('09:40:00', 11, 'BOT +100 AMD @10.00', '', '-1000.00') + L('10:00:00', 12, 'SOLD -200 AMD @11.00', '', '2200.00');
  const b = a + L('11:00:00', 13, 'BOT +100 AMD @10.50', '', '-1050.00');
  const c1 = commitImport({ text: base + a, riskDollars: 100 });
  const c2 = commitImport({ text: base + b, riskDollars: 100 });
  const held = previewImport({ text: base + b, riskDollars: 100 });
  must(c1.added === 1 && c2.added === 0 && held.items.map(i => i.flags.join()).join('|') === 'duplicate|overlap', 'reversal across two overlapping files: the long is a duplicate; the short it flipped into is held back because AMD is already in the journal that day');
  const c3 = commitImport({ text: base + b, riskDollars: 100, includeOverlaps: true });
  const c4 = commitImport({ text: base + b, riskDollars: 100, includeOverlaps: true });
  const rows = journalRows('mine');
  must(c3.added === 1 && c4.added === 0 && rows.length === 2 && rows.map(r => r.side).join() === 'long,short', 'after confirming, the short is added once; the long is never doubled and another import adds nothing');
}

// ---------- the AI can only name a plain file ----------
for (const bad_ of ['../config.local.json', 'a/b.csv', '..', 'C:\\Users\\x.csv', '.hidden', 'x\\..\\y.csv']) {
  let msg = ''; try { readStatementFile(bad_); } catch (e) { msg = e.message; }
  must(/just the name/.test(msg), `file name "${bad_}" is refused`);
}
must(readStatementFile('@sample').startsWith('Account Statement for DEMO-0002'), '"@sample" reads the bundled statement');

fs.rmSync(TMP, { recursive: true, force: true });
if (bad) { console.log(`\n${bad} check(s) failed`); process.exit(1); }
console.log('\nall import checks passed');
