// Journal import: preview first, then write only what the trader confirmed.
// Nothing is added until commitImport is called with an explicit 1R in dollars. The journal is backed up before every write.
// What an export cannot tell us is left blank, never invented: no stop, no setup, no feeling, no "followed my rules".
// R is the one assumed number: result_r = net profit or loss / the dollar value of 1R the trader confirms.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT } from './config.js';
import { parseStatement } from './statements.js';
import { buildRoundTrips } from './roundtrips.js';
import { journalRows, addTrade, JOURNAL } from './journal.js';
import { riskConfig, round } from './risk.js';
import { MICRO_NOTE } from './futures.js';

export const STATEMENTS_DIR = path.join(DATA, 'statements');
export const TIME_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Singapore', 'Australia/Sydney'];

// The AI and the UI may only name a plain file inside data/statements (or the bundled sample). No paths, so nothing else on disk is reachable.
export function readStatementFile(name) {
  if (name === '@sample') return fs.readFileSync(path.join(ROOT, 'kit', 'sample-thinkorswim.csv'), 'utf8');
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(name || '') || name.includes('..')) throw new Error('Give just the name of a file in data/statements (letters, numbers, spaces, dots, dashes), for example march.csv.');
  const f = path.join(STATEMENTS_DIR, name);
  if (!fs.existsSync(f)) throw new Error(`No file "${name}" in data/statements. Put the exported statement there first.`);
  return fs.readFileSync(f, 'utf8');
}
export function listStatementFiles() { try { return fs.readdirSync(STATEMENTS_DIR).filter(n => /\.csv$/i.test(n)); } catch { return []; } }

const stamp = t => t.replace(/[-:]/g, '');
const marker = t => `[imported:${t.symbol}:${stamp(t.openedAt)}>${stamp(t.closedAt)}]`;
const trim = n => String(Math.round(n * 10000) / 10000);

function toRow(t, oneR, source) {
  const bits = [marker(t), `1R = $${oneR} (assumed: the export has no stop)`, `fees $${t.fees}`, `source ${source}`];
  if (t.kind === 'option') bits.push(`option, ${t.shares === 1 ? '1 contract' : `${trim(t.shares)} contracts`}, x${trim(t.multiplier)}`);
  if (t.expired) bits.push(`no closing trade in the statement: expiry on ${t.expiry} assumed, exit $0`);
  if (t.kind === 'future') bits.push(`futures, ${t.shares === 1 ? '1 contract' : `${trim(t.shares)} contracts`}, $${trim(t.multiplier)} per point`);
  if (t.openedSession !== t.closedSession) bits.push(`held from ${t.openedSession}`); // futures: by exchange session, so an evening fill is not an overnight hold
  if (t.scaledIn) bits.push('scaled in');
  if (t.partialExits) bits.push('partial exits');
  return { date: t.closedSession, symbol: t.symbol, side: t.side, entry: trim(t.entry), exit: trim(t.exit), shares: trim(t.shares), stop: '', result_r: round(t.net / oneR, 2),
    setup: '', rule_followed: '', emotion: '', notes: bits.join('. ') };
}

// `parsed` can be passed in already read (the Schwab feeder does this); otherwise `text` is parsed here.
export function previewImport({ text, parsed: given, format = 'auto', tz = 'America/New_York', riskDollars, includeUnsure = false, includeOverlaps = false, includeExpired = false }) {
  const parsed = given || parseStatement(text, { format, tz });
  let run = buildRoundTrips(parsed.fills);
  // Expiry is inferred, never read: an option position counts as expired only when its expiry date is strictly before the end of the statement.
  // If that end date is unknown nothing is treated as expired. The close is a fixed 16:00 on the expiry day so a re-import matches and ordering holds.
  const asOf = parsed.asOf || null;
  const synth = asOf ? run.open.filter(o => o.kind === 'option' && o.expiry && o.expiry < asOf).map(o => ({ date: o.expiry, time: '16:00:00', sessionDate: o.expiry, symbol: o.symbol, side: o.side === 'long' ? 'sell' : 'buy', qty: o.qty, price: 0, fees: 0, multiplier: o.multiplier, kind: 'option', expiry: o.expiry, synthetic: 'expiry', ref: null })) : [];
  if (synth.length) run = buildRoundTrips([...parsed.fills, ...synth]);
  const { trips, open, warnings: engineWarnings, orphans } = run;
  const cfg = riskConfig();
  const defaultOneR = round(cfg.account.size * cfg.account.riskPct / 100);
  const oneR = Number.isFinite(riskDollars) && riskDollars > 0 ? riskDollars : defaultOneR;

  const existing = journalRows('mine');
  const markers = new Set(existing.flatMap(r => (r.notes || '').match(/\[imported:[^\]]+\]/g) || []));
  const days = new Set(existing.map(r => `${(r.date || '').slice(0, 10)}|${(r.symbol || '').toUpperCase()}`));

  const items = trips
    .slice().sort((a, b) => a.closedSession.localeCompare(b.closedSession) || a.openedAt.localeCompare(b.openedAt))
    .map(t => {
      const row = toRow(t, oneR, parsed.format), flags = [];
      if (markers.has(marker(t))) flags.push('duplicate');
      else if (days.has(`${row.date}|${t.symbol}`)) flags.push('overlap');
      if (t.mayBeExistingHolding) flags.push('check_short');
      if (t.expired) flags.push('expired');
      const ok = !flags.includes('duplicate') && flags.every(f => (f === 'overlap' ? includeOverlaps : f === 'check_short' ? includeUnsure : f === 'expired' ? includeExpired : false));
      return { row, flags, willAdd: ok, netDollars: t.net, fees: t.fees, holdMinutes: t.holdMinutes, opened: t.openedAt, closed: t.closedAt };
    });

  const count = f => items.filter(i => i.flags.includes(f)).length;
  const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const warnings = [...engineWarnings];
  if (count('check_short')) warnings.push(`${s(count('check_short'), 'trade starts', 'trades start')} with a sale and ${count('check_short') === 1 ? 'looks' : 'look'} like ${count('check_short') === 1 ? 'a short' : 'shorts'}. ${parsed.effects ? 'Account Trade History had no open/close flag for' : 'The file has no open/close flag (include the Account Trade History section when you export), so for'} ${count('check_short') === 1 ? 'this trade' : 'these trades'}: if you were selling shares or contracts you already held, the profit or loss would be the wrong sign. ${count('check_short') === 1 ? 'It is' : 'They are'} held back unless you say ${count('check_short') === 1 ? 'it really was a short' : 'they really were shorts'}. To be safe, export from before you opened the position.`);
  if (count('overlap')) warnings.push(`${s(count('overlap'), 'trade matches', 'trades match')} a day and symbol you already have in your journal (maybe logged by hand). ${count('overlap') === 1 ? 'It is' : 'They are'} held back so nothing is counted twice.`);
  if (count('expired')) warnings.push(`${s(count('expired'), 'option position passed', 'option positions passed')} its expiry with no closing trade in the statement (${items.filter(i => i.flags.includes('expired')).map(i => i.row.symbol).join(', ')}). ${count('expired') === 1 ? 'It is' : 'They are'} held back. If ${count('expired') === 1 ? 'it' : 'they'} expired worthless, tick the box to add ${count('expired') === 1 ? 'it' : 'them'} with an exit of $0 (a bought option loses the whole premium, a sold one keeps it). Do not add one that was assigned, exercised, or is an in-the-money cash-settled option: the real result is not $0, so enter those by hand.`);
  if (parsed.effects && parsed.effects.unmatchedFills > 0) warnings.push(`Open/close flags from Account Trade History matched ${parsed.effects.matched} of ${parsed.effects.matched + parsed.effects.unmatchedFills} share and option fills. The rest are judged without a flag, as before.`);
  const cash = parsed.cashCheck;
  if (cash?.mismatched) warnings.push(`The cash amount on ${cash.mismatched} of ${cash.checked} trade lines does not match quantity x price (x the multiplier). Check these before adding: ${cash.examples.join('; ')}.`);
  if (count('duplicate')) warnings.push(`${count('duplicate')} trade${count('duplicate') === 1 ? ' was' : 's were'} already imported and will be skipped.`);
  const sk = parsed.skipped;
  if (sk.options || sk.futures || sk.other) warnings.push(`Not imported: ${[sk.options && `${sk.options} options line${sk.options === 1 ? '' : 's'} (only single options are read; any spread or strategy is skipped, never imported leg by leg)`, sk.futures && `${sk.futures} futures line${sk.futures === 1 ? '' : 's'} (the contract is not in the table or the line could not be read)`, sk.other && `${sk.other} other line${sk.other === 1 ? '' : 's'}`].filter(Boolean).join(', ')}.${sk.examples.length ? ` For example: ${sk.examples.slice(0, 2).join('; ')}.` : ''}`);
  if (trips.some(t => t.kind === 'future')) warnings.push("Futures dollars use the dollars-per-point in Alphaline's contract table (for example ES $50, MES $5). Compare one trade with your statement before trusting the R.");
  const micros = new Set(parsed.fills.filter(f => f.micro).map(f => f.symbol));
  if (trips.some(t => micros.has(t.symbol))) warnings.push(MICRO_NOTE);
  if (parsed.unreadable.length) warnings.push(`${parsed.unreadable.length} trade line${parsed.unreadable.length === 1 ? '' : 's'} could not be read, for example: ${parsed.unreadable[0]}`);
  const openOptions = open.filter(o => o.kind === 'option');
  if (openOptions.length && !asOf) warnings.push(`The end date of this statement could not be read, so no option is treated as expired. ${openOptions.length === 1 ? 'This option is' : 'These options are'} left open: ${openOptions.map(o => o.symbol).join(', ')}.`);
  if (trips.some(t => t.kind === 'option')) warnings.push('Options are counted per contract at x100 (or the size printed on the line). Compare one trade with your statement before trusting the R.');
  if (open.length) warnings.push(`${open.length} position${open.length === 1 ? ' is' : 's are'} still open at the end of the file and not imported: ${open.map(o => `${o.qty} ${o.symbol}`).join(', ')}.`);
  if (orphans.length) warnings.push(`${orphans.length} closing fill${orphans.length === 1 ? '' : 's'} (${[...new Set(orphans.map(o => o.symbol))].join(', ')}) close${orphans.length === 1 ? 's' : ''} a position opened before this period, so there is nothing to match ${orphans.length === 1 ? 'it' : 'them'} to. Not imported. Fetch from an earlier date to include ${orphans.length === 1 ? 'it' : 'them'}.`);
  if (!parsed.fills.length) warnings.push(parsed.format === 'schwab' ? 'No share or futures trades were found for this account and period.' : 'No share or futures trades were found in this file.');

  return {
    format: parsed.format, timeZone: parsed.format === 'schwab' ? 'America/New_York' : tz, fillsRead: parsed.fills.length, tradesFound: items.length,
    oneR: { dollars: oneR, source: Number.isFinite(riskDollars) && riskDollars > 0 ? 'you' : 'config default', message: `Every result is shown in R, where 1R = $${oneR}. The export has no stop, so this is an assumption. Set it to what you actually risk per trade, or every R in your journal will be off.` },
    cashCheck: cash ? { checked: cash.checked, mismatched: cash.mismatched } : null,
    source: parsed.format, orphans: orphans.length, asOf, expired: count('expired'),
    timeZoneNote: parsed.format === 'schwab' ? 'Schwab gives exact times. They were converted to New York time, which your journal dates use.' : tz === 'America/New_York' ? 'Fill times were read as New York time.' : `Fill times were read as ${tz} and converted to New York time, which is what your journal dates use.`,
    willAdd: items.filter(i => i.willAdd).length, heldBack: items.filter(i => !i.willAdd && !i.flags.includes('duplicate')).length, duplicates: count('duplicate'),
    netDollars: round(items.reduce((a, i) => a + i.netDollars, 0)), items, open, skipped: sk, warnings,
    note: 'Blank on purpose: stop, setup, how you felt, and "followed my rules". An export cannot know them. Fill them in the journal if you want them counted.',
  };
}

export function commitImport(args) {
  if (!(Number.isFinite(args.riskDollars) && args.riskDollars > 0)) throw new Error('Confirm what 1R is in dollars (riskDollars) before importing. It sets every imported result.');
  const pv = previewImport(args);
  const toAdd = pv.items.filter(i => i.willAdd);
  if (!toAdd.length) return { added: 0, backup: null, preview: pv, message: 'Nothing to add.' };
  let backup = null;
  if (fs.existsSync(JOURNAL)) {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    backup = path.join(DATA, `journal.backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.csv`);
    fs.copyFileSync(JOURNAL, backup);
  }
  for (const i of toAdd) addTrade(i.row);
  return { added: toAdd.length, backup, oneR: pv.oneR.dollars, message: `Added ${toAdd.length} trade${toAdd.length === 1 ? '' : 's'}.` };
}
