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
must(parsed.fills.length === 16 && parsed.skipped.options === 1 && parsed.skipped.futures === 1 && parsed.skipped.other === 0, 'thinkorswim: 16 share fills read; 1 options and 1 futures line counted, not dropped');
must(!parsed.fills.some(f => f.symbol === 'MSFT' && f.price === 12.5), 'thinkorswim: balance and dividend rows are not read as trades');
{
  const messy = '\uFEFF' + text.replace(/\n/g, '\r\n').replace('-0.70,-35280.00', '(0.70),-35280.00').replace('8/24/26,09:36:41', '08/24/2026,09:36:41');
  const m = parseThinkorswim(messy);
  must(m.fills.length === 16 && m.fills.find(f => f.ref === '4001').fees === 0.7 && m.fills.find(f => f.ref === '4002').date === '2026-08-24', 'thinkorswim: BOM, CRLF, "(0.70)" fees, 4-digit years and comma-padded blank rows all read');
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
must(pv.tradesFound === 7 && pv.fillsRead === 16 && pv.willAdd === 6 && pv.heldBack === 1 && pv.netDollars === 1108.6, 'preview: 7 trades, net $1,108.60, 6 will be added, 1 held back');
must(pv.open.length === 1 && pv.open[0].symbol === 'QQQ' && pv.skipped.options === 1 && pv.skipped.futures === 1, 'preview: QQQ left open; options and futures skipped and counted');
{
  const byS = Object.fromEntries(pv.items.map(i => [i.row.symbol + '-' + i.row.side, i]));
  must(byS['NVDA-long'].row.result_r === 3.08 && byS['TSLA-long'].row.result_r === 2.31 && byS['AMD-short'].row.result_r === 2.57 && byS['SPY-long'].row.result_r === -0.76 && byS['AAPL-long'].row.result_r === 0.99 && byS['AAPL-short'].row.result_r === 0.89 && byS['MSFT-long'].row.result_r === 2, 'preview: R values at 1R = $100 are 3.08, 2.31, 2.57, -0.76, 0.99, 0.89, 2');
  must(byS['AMD-short'].flags.includes('check_short') && !byS['AMD-short'].willAdd, 'preview: the short that opens the file is held back by default');
  must(byS['MSFT-long'].row.date === '2026-08-25' && /held from 2026-08-24/.test(byS['MSFT-long'].row.notes), 'preview: an overnight trade is dated by its exit and says when it was opened');
  must(pv.items.slice(0, 6).map(i => i.row.symbol).join() === 'NVDA,TSLA,AMD,SPY,AAPL,AAPL', 'preview: trades come out in entry order within a day');
}
must(previewImport({ text, riskDollars: 200 }).items[0].row.result_r === 1.54 && previewImport({ text }).oneR.source === 'config default' && previewImport({ text, riskDollars: 250 }).oneR.source === 'you', 'preview: 1R changes every R, and it says whether the figure came from the config default or from the trader');
must(!fs.existsSync(path.join(TMP, 'journal.backup-x')) && journalRows('mine').length === 0, 'preview writes nothing to the journal');

// ---------- commit ----------
{
  let err = ''; try { commitImport({ text }); } catch (e) { err = e.message; }
  must(/Confirm what 1R is/.test(err) && journalRows('mine').length === 0, 'commit is refused until the trader gives 1R in dollars');
}
const c1 = commitImport({ text, riskDollars: 100 });
must(c1.added === 6 && journalRows('mine').length === 6, 'commit adds the 6 trades that are not held back');
must(journalRows('mine').map(r => r.symbol).join() === 'NVDA,TSLA,SPY,AAPL,AAPL,MSFT', 'journal rows are in entry order');
{
  const r = journalRows('mine')[0];
  must(r.stop === '' && r.setup === '' && r.rule_followed === '' && r.emotion === '' && /^\[imported:NVDA:/.test(r.notes), 'unknown fields stay blank; the row carries its import marker');
}
const c2 = commitImport({ text, riskDollars: 100 });
must(c2.added === 0 && journalRows('mine').length === 6, 're-importing the same statement adds zero rows');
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
  const c = commitImport({ text, riskDollars: 100, includeOverlaps: true, includeUnsure: true });
  must(c.added === 7 && journalRows('mine').length === 8, 'with both boxes ticked the held-back trades are added (7 new rows plus the hand-logged one)');
}
{
  const startsMid = 'date,time,symbol,side,quantity,price,fees\n2026-08-24,09:40:00,ABC,sell,100,50,0\n2026-08-24,10:10:00,ABC,buy,100,49,0\n';
  const p = previewImport({ text: startsMid, riskDollars: 100 });
  must(p.items[0].flags.includes('check_short') && p.willAdd === 0 && p.warnings.some(w => /sale/.test(w) && /export from before/.test(w)), 'a file that opens with a sale is held back and the preview says why');
}

// ---------- an all-imported journal does not manufacture mistakes ----------
resetJournal();
commitImport({ text, riskDollars: 100, includeUnsure: true });
{
  const d = weeklyDigest({ which: 'mine', asOf: '2026-08-25' });
  const ids = d.mistakes.map(m => m.id);
  must(!ids.includes('no_stop') && !ids.includes('no_setup') && !ids.includes('oversize') && !ids.includes('rule_break'), 'digest: imported trades are never tagged no stop, no setup, oversize or rule break');
  must(!d.bySetup.some(g => g.name === '(blank)') && !d.byEmotion.some(g => g.name === '(blank)') && d.notes.some(n => /Imported trades have no stop/.test(n)), 'digest: no "(blank)" groups, and a note explains the gap');
  const rows = derive(tradeRows('mine').trades);
  must(rows.length === 7 && rows.every(r => r.imported), 'the journal reads back all 7 trades as imported');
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
