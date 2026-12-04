// Statement parsers: broker file in, plain fills out. Nothing is guessed silently: every line that is not a share trade is counted
// and shown by type, never dropped.
// Futures come from the statement's own "Futures Statements" section (columns Trade Date, Exec Date, Exec Time, Type, Ref #, Description, ...),
// which is how the same importer documents it; no real export of that section has been seen either. The multiplier comes from lib/futures.js.
// The thinkorswim layout (an "Account Statement" export with a "Cash Balance" section whose DESCRIPTION reads "BOT +200 NVDA @176.40",
// and fills stamped in the desktop's own clock) follows what the importer in simonro/Trading-Journal-AI (MIT) documents. It has NOT
// been checked against a real export of yours yet, so the preview always shows what was read before anything is written.
import { etParts } from './time.js';
import { futuresContract } from './futures.js';
import { parseTosOption, optionLabel, tosExpiry } from './options.js';

// --- time zone: thinkorswim stamps fills with the computer's local clock. Journal dates are New York dates. ---
const fmtCache = new Map();
function zoneParts(sec, tz) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); fmtCache.set(tz, f); }
  const p = {};
  for (const x of f.formatToParts(new Date(sec * 1000))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
export function validTimeZone(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } }

// A wall-clock date and time in `tz` becomes the New York date and time.
export function toNewYork(date, time, tz = 'America/New_York') {
  if (!tz || tz === 'America/New_York') return { date, time };
  if (!validTimeZone(tz)) throw new Error(`Unknown time zone "${tz}". Use a name like America/Chicago or Asia/Dubai.`);
  const [y, m, d] = date.split('-').map(Number), [hh, mm, ss] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm, ss || 0) / 1000;
  const off = s => { const p = zoneParts(s, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) / 1000 - s; };
  let sec = wall - off(wall); sec = wall - off(sec);
  const e = etParts(sec);
  return { date: e.date, time: `${String(e.h).padStart(2, '0')}:${String(e.mi).padStart(2, '0')}:${String(e.s).padStart(2, '0')}` };
}

// --- small helpers ---
export function normalizeDate(s) {
  const t = String(s || '').trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}
const normTime = s => { const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(s || '').trim()); return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}` : null; };
// "$1,234.56", "-1.20", "(0.70)" -> number. Blank -> 0.
export function money(v) {
  const s = String(v ?? '').trim().replace(/[$,"]/g, '');
  if (!s) return 0;
  const neg = /^\(.*\)$/.test(s);
  const n = parseFloat(neg ? s.slice(1, -1) : s);
  return Number.isFinite(n) ? (neg ? -n : n) : 0;
}
function splitLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
const clean = text => String(text).replace(/^﻿/, '').split(/\r?\n/);
const isBlank = l => !l.trim() || !l.replace(/,/g, '').trim(); // Excel pads empty rows with commas

// --- thinkorswim ---
const STOCK = /^(BOT|SOLD)\s+([+-]?[\d,]*\.?\d+)\s+([A-Z][A-Z0-9.\-]*)\s+@\s*([\d,]*\.?\d+)\s*$/i;

function sections(lines) {
  const out = []; let cur = null;
  for (const line of lines) {
    if (isBlank(line)) { cur = null; continue; }
    if (!cur) { cur = { name: line.replace(/,+$/, '').replace(/^"|"$/g, '').trim(), rows: [] }; out.push(cur); continue; }
    cur.rows.push(splitLine(line));
  }
  return out;
}

export function looksLikeThinkorswim(text) { return /(^|\n)\s*DATE\s*,\s*TIME\s*,\s*TYPE\s*,.*DESCRIPTION/i.test(String(text).replace(/^﻿/, '')); }

const FUTURE_LINE = /^(BOT|SOLD)\s+([+-]?[\d,]*\.?\d+)\s+(\/[A-Z0-9]+)(?::[A-Z0-9]+)?\s+@\s*([\d,]*\.?\d+)/i;
// The exchange's trade date can differ from the clock date (an evening fill counts toward the next session), but never by more than a few days.
// Anything further apart is a misread, so the clock date is used instead.
const nearDays = (a, b) => Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) - Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10))) <= 4 * 86400000;
export const sessionOr = (session, real) => (session && nearDays(session, real) ? session : real);

// The "Account Trade History" section lists each execution with its Pos Effect (TO OPEN / TO CLOSE), which Cash Balance lacks. Rows are matched to
// Cash Balance fills by date, second, symbol, side, quantity and price; a fill with no match keeps no flag. Shares and single options only.
// The layout (",Exec Time,Spread,Side,Qty,Pos Effect,Symbol,Exp,Strike,Type,Price,Net Price,Order Type") is as documented, not checked against your export.
function parseEffects(sec) {
  if (!sec) return null;
  const hi = sec.rows.findIndex(r => r.some(c => c.trim().toUpperCase() === 'POS EFFECT'));
  if (hi < 0) return null;
  const col = Object.fromEntries(sec.rows[hi].map((c, i) => [c.trim().toUpperCase(), i]));
  if (!['EXEC TIME', 'SIDE', 'QTY', 'SYMBOL', 'PRICE'].every(k => k in col)) return null;
  const pending = new Map(); let rows = 0;
  for (const r of sec.rows.slice(hi + 1)) {
    const get = k => (k in col && col[k] < r.length ? r[col[k]].trim() : '');
    const pe = get('POS EFFECT').toUpperCase(), spread = get('SPREAD').toUpperCase();
    const effect = /OPEN/.test(pe) ? 'OPENING' : /CLOSE/.test(pe) ? 'CLOSING' : null;
    if (!effect || (spread && spread !== 'STOCK' && spread !== 'SINGLE')) continue;
    const [d, t] = get('EXEC TIME').split(/\s+/), date = normalizeDate(d), time = normTime(t);
    const side = /^B/i.test(get('SIDE')) ? 'buy' : /^S/i.test(get('SIDE')) ? 'sell' : null;
    const qty = Math.abs(parseFloat(get('QTY').replace(/,/g, ''))), price = parseFloat(get('PRICE').replace(/,/g, ''));
    const type = get('TYPE').toUpperCase(), sym = get('SYMBOL').toUpperCase();
    let symbol = sym;
    if (type === 'CALL' || type === 'PUT') {
      const expiry = tosExpiry(get('EXP')), strike = parseFloat(get('STRIKE').replace(/,/g, ''));
      if (!expiry || !(strike > 0)) continue;
      symbol = optionLabel({ underlying: sym, expiry, strike, type });
    } else if (type && type !== 'STOCK' && type !== 'ETF') continue;
    if (!date || !time || !side || !(qty > 0) || !(price > 0) || !symbol) continue;
    const key = effectKey(date, time, symbol, side, qty, price);
    (pending.get(key) || pending.set(key, []).get(key)).push(effect); rows++;
  }
  return { pending, rows, matched: 0 };
}
const effectKey = (date, time, symbol, side, qty, price) => `${date} ${time}|${symbol}|${side}|${qty}|${price.toFixed(4)}`;
const takeEffect = (eff, date, time, symbol, side, qty, price) => {
  const list = eff && eff.pending.get(effectKey(date, time, symbol, side, qty, price));
  if (!list || !list.length) return undefined;
  eff.matched++; return list.shift();
};

function parseFuturesSection(sec, tz, skipped, bad) {
  const hi = sec.rows.findIndex(r => { const u = r.map(c => c.trim().toUpperCase()); return u.includes('DESCRIPTION') && (u.includes('EXEC TIME') || u.includes('EXEC DATE') || u.includes('TRADE DATE')); });
  if (hi < 0) return [];
  const col = Object.fromEntries(sec.rows[hi].map((c, i) => [c.trim().toUpperCase(), i]));
  const fills = [];
  for (const row of sec.rows.slice(hi + 1)) {
    const get = k => (k in col && col[k] < row.length ? row[col[k]].trim() : '');
    if (get('TYPE').toUpperCase() !== 'TRD' && get('TYPE').toUpperCase() !== 'TRADE') continue;
    const desc = get('DESCRIPTION').replace(/^="?|"$/g, '').replace(/^"|"$/g, '').trim();
    const m = FUTURE_LINE.exec(desc);
    const skip = why => { skipped.futures++; if (skipped.examples.length < 4) skipped.examples.push(`${desc.slice(0, 40)} (${why})`); };
    if (!m) { skip('not a line this reads'); continue; }
    let fc; try { fc = futuresContract(m[3]); } catch (e) { skip('contract not in the table, so its dollars per point are unknown'); continue; }
    const trade = normalizeDate(get('TRADE DATE')), execDate = normalizeDate(get('EXEC DATE')) || trade, time = normTime(get('EXEC TIME'));
    const qty = Math.abs(parseFloat(m[2].replace(/,/g, ''))), price = parseFloat(m[4].replace(/,/g, ''));
    if (!execDate || !time || !(qty > 0) || !(price > 0)) { bad.push(desc.slice(0, 60)); continue; }
    const ny = toNewYork(execDate, time, tz);
    fills.push({ date: ny.date, time: ny.time, sessionDate: sessionOr(trade, ny.date), symbol: fc.contract, side: m[1].toUpperCase() === 'BOT' ? 'buy' : 'sell', qty, price,
      fees: Math.abs(money(get('MISC FEES'))) + Math.abs(money(get('COMMISSIONS & FEES'))), multiplier: fc.multiplier, kind: 'future', micro: fc.micro, ref: get('REF #').replace(/^="?|"$/g, '') || null });
  }
  return fills;
}

// The end of the statement's date range, from its first line ("... since 8/24/26 through 8/25/26"). Null when it cannot be read.
// Option expiry is only ever inferred from this date, so an unreadable one means nothing is treated as expired.
export function statementEnd(text) {
  const first = clean(text).filter(l => !isBlank(l)).slice(0, 2).join(' ');
  const m = /through\s+(\d{1,2}\/\d{1,2}\/(?:\d{2}|\d{4}))/i.exec(first);
  return m ? normalizeDate(m[1]) : null;
}

export function parseThinkorswim(text, { tz = 'America/New_York' } = {}) {
  const secs = sections(clean(text));
  const cash = secs.find(s => s.rows.some(r => r.map(c => c.trim().toUpperCase()).includes('DESCRIPTION') && r.map(c => c.trim().toUpperCase()).includes('DATE')));
  if (!cash) throw new Error('No "Cash Balance" section found. In thinkorswim, export the Account Statement (Monitor tab, Account Statement) for your date range and use the whole file.');
  const hi = cash.rows.findIndex(r => r.map(c => c.trim().toUpperCase()).includes('DESCRIPTION'));
  const col = Object.fromEntries(cash.rows[hi].map((c, i) => [c.trim().toUpperCase(), i]));
  const need = ['DATE', 'TIME', 'TYPE', 'DESCRIPTION'];
  const missing = need.filter(k => !(k in col));
  if (missing.length) throw new Error(`The Cash Balance section is missing these columns: ${missing.join(', ')}.`);
  const fills = [], skipped = { options: 0, futures: 0, other: 0, examples: [] }, bad = [];
  const futSec = secs.find(s => s !== cash && /future/i.test(s.name));
  const futFills = futSec ? parseFuturesSection(futSec, tz, skipped, bad) : [];
  // Cross-check: what thinkorswim says the cash moved against quantity x price x multiplier, which catches a wrong option multiplier or a
  // misread line using your own file. The AMOUNT column may or may not already include fees, so either is accepted. It only ever warns.
  const cashCheck = { checked: 0, mismatched: 0, examples: [] };
  const checkCash = (raw, side, qty, price, mult, fees, desc) => {
    const amount = money(raw);
    if (!raw || !amount) return;
    const gross = (side === 'buy' ? -1 : 1) * qty * price * mult;
    cashCheck.checked++;
    if (Math.abs(amount - gross) <= 0.015 || Math.abs(amount - (gross - fees)) <= 0.015) return;
    cashCheck.mismatched++;
    if (cashCheck.examples.length < 3) cashCheck.examples.push(`${desc.slice(0, 50)}: file says ${amount.toFixed(2)}, quantity x price${mult === 1 ? '' : ` x ${mult}`} is ${gross.toFixed(2)}`);
  };
  const eff = parseEffects(secs.find(s => s !== cash && /trade history/i.test(s.name)));
  for (const row of cash.rows.slice(hi + 1)) {
    const get = k => (k in col && col[k] < row.length ? row[col[k]].trim() : '');
    if (get('TYPE').toUpperCase() !== 'TRD') continue; // balance, interest, dividends and the like are not trades
    let desc = get('DESCRIPTION').replace(/^="?|"$/g, '').replace(/^"|"$/g, '').trim();
    const m = STOCK.exec(desc);
    if (!m) {
      const opt = parseTosOption(desc);
      if (opt && !opt.unsupported) {
        const date = normalizeDate(get('DATE')), time = normTime(get('TIME'));
        if (!date || !time || !(opt.qty > 0) || !(opt.price > 0)) { bad.push(desc.slice(0, 60)); continue; }
        const ny = toNewYork(date, time, tz), effect = takeEffect(eff, date, time, opt.label, opt.side, opt.qty, opt.price);
        fills.push({ ...(effect && { effect }), date: ny.date, time: ny.time, symbol: opt.label, side: opt.side, qty: opt.qty, price: opt.price,
          fees: Math.abs(money(get('MISC FEES'))) + Math.abs(money(get('COMMISSIONS & FEES'))), multiplier: opt.multiplier, kind: 'option', optionKind: opt.kind, underlying: opt.underlying, expiry: opt.expiry, ref: get('REF #').replace(/^="?|"$/g, '') || null });
        checkCash(get('AMOUNT'), opt.side, opt.qty, opt.price, opt.multiplier, fills.at(-1).fees, desc);
        continue;
      }
      if (opt && opt.unsupported) { skipped.options++; if (skipped.examples.length < 4) skipped.examples.push(`${desc.slice(0, 50)} (${opt.unsupported}: spreads and strategies are not read)`); continue; }
      const kind = /\b(CALL|PUT)\b|VERTICAL|CONDOR|BUTTERFLY|STRADDLE|STRANGLE|ROLL|COVERED/i.test(desc) ? 'options' : /(^|\s)\//.test(desc) ? 'futures' : 'other';
      // With a Futures Statements section, futures lines here are the same trades again (or cash entries): counting them would double them.
      if (kind === 'futures' && futSec) continue;
      skipped[kind]++; if (skipped.examples.length < 4) skipped.examples.push(desc.slice(0, 70));
      continue;
    }
    const date = normalizeDate(get('DATE')), time = normTime(get('TIME'));
    const qty = Math.abs(parseFloat(m[2].replace(/,/g, ''))), price = parseFloat(m[4].replace(/,/g, ''));
    if (!date || !time || !(qty > 0) || !(price > 0)) { bad.push(desc.slice(0, 60)); continue; }
    const ny = toNewYork(date, time, tz), side = m[1].toUpperCase() === 'BOT' ? 'buy' : 'sell', effect = takeEffect(eff, date, time, m[3].toUpperCase(), side, qty, price);
    fills.push({ ...(effect && { effect }), date: ny.date, time: ny.time, symbol: m[3].toUpperCase(), side: m[1].toUpperCase() === 'BOT' ? 'buy' : 'sell', qty, price,
      fees: Math.abs(money(get('MISC FEES'))) + Math.abs(money(get('COMMISSIONS & FEES'))), multiplier: 1, ref: get('REF #').replace(/^="?|"$/g, '') || null });
    checkCash(get('AMOUNT'), side, qty, price, 1, fills.at(-1).fees, desc);
  }
  const readable = fills.length;
  return { fills: [...fills, ...futFills], skipped, unreadable: bad, asOf: statementEnd(text),
    cashCheck, effects: eff ? { rows: eff.rows, matched: eff.matched, unmatchedFills: readable - eff.matched } : null };
}

// --- generic fills CSV (any broker): date,time,symbol,side,quantity,price[,fees][,multiplier] ---
export function parseGeneric(text, { tz = 'America/New_York' } = {}) {
  const lines = clean(text).filter(l => !isBlank(l));
  const head = splitLine(lines.shift() || '').map(h => h.trim().toLowerCase());
  const idx = n => head.indexOf(n);
  const required = ['date', 'time', 'symbol', 'side', 'quantity', 'price'];
  const missing = required.filter(k => idx(k) < 0);
  if (missing.length) throw new Error(`Generic fills need these columns: ${required.join(', ')} (optional: fees, multiplier). Missing: ${missing.join(', ')}.`);
  const fills = [], bad = [];
  for (const line of lines) {
    const c = splitLine(line), g = k => (idx(k) >= 0 ? (c[idx(k)] || '').trim() : '');
    const date = normalizeDate(g('date')), time = normTime(g('time')), side = /^(buy|bot|b|long)$/i.test(g('side')) ? 'buy' : /^(sell|sold|s|short)$/i.test(g('side')) ? 'sell' : null;
    const qty = Math.abs(money(g('quantity'))), price = money(g('price'));
    if (!date || !time || !side || !(qty > 0) || !(price > 0) || !g('symbol')) { bad.push(line.slice(0, 60)); continue; }
    const ny = toNewYork(date, time, tz);
    fills.push({ date: ny.date, time: ny.time, symbol: g('symbol').toUpperCase(), side, qty, price, fees: Math.abs(money(g('fees'))), multiplier: g('multiplier') ? money(g('multiplier')) : 1, ref: null });
  }
  return { fills, skipped: { options: 0, futures: 0, other: 0, examples: [] }, unreadable: bad };
}

export function detectFormat(text) {
  if (looksLikeThinkorswim(text)) return 'thinkorswim';
  const head = (clean(text).find(l => !isBlank(l)) || '').toLowerCase();
  if (['date', 'time', 'symbol', 'side', 'quantity', 'price'].every(k => head.includes(k))) return 'generic';
  return null;
}

export function parseStatement(text, { format = 'auto', tz } = {}) {
  const f = format === 'auto' ? detectFormat(text) : format;
  if (!f) throw new Error('Could not tell what kind of file this is. Alphaline reads a thinkorswim Account Statement CSV, or a CSV with the columns date,time,symbol,side,quantity,price.');
  return { format: f, ...(f === 'thinkorswim' ? parseThinkorswim(text, { tz }) : parseGeneric(text, { tz })) };
}
