// Schwab Trader API, READ ONLY: your account list and your trade history, nothing else.
// This file can make exactly two kinds of request, both GET:
//   /trader/v1/accounts/accountNumbers
//   /trader/v1/accounts/{account hash}/transactions   (types=TRADE)
// Any other path is refused before a request is made, and a test checks that no order path appears anywhere in lib/.
// The Schwab Trader API can place orders. Alphaline never does: there is no code for it here or anywhere else.
// Endpoint names and the transaction shape follow the open-source clients schwab-py and Trading-Journal-AI (MIT). They have not been
// checked against your account yet: the preview shows what was read before anything is written.
import { makeAuth } from './schwab-auth.js';
import { etParts, parseTime } from './time.js';
import { futuresContract } from './futures.js';
import { sessionOr } from './statements.js';
import { parseOCC, pairVertical, optionLabel } from './options.js';

const BASE = 'https://api.schwabapi.com';
const ALLOWED = [/^\/trader\/v1\/accounts\/accountNumbers$/, /^\/trader\/v1\/accounts\/[A-Za-z0-9]+\/transactions$/];
export const auth = makeAuth({ secretKey: 'schwabTrader', fallbackKey: 'schwab', tokenName: 'schwab-trader-token.json', loginCmd: 'npm run schwab-trader-login' });
const MAX_WINDOW_DAYS = 360; // Schwab allows at most a year between the start and end of one request

const explain = (status, body) => status === 401 ? 'Schwab did not accept the login (401). Run: npm run schwab-trader-login'
  : status === 403 ? 'Schwab refused the request (403). Your app may not have "Accounts and Trading Production" approved yet, or this account is not linked to it.'
  : status === 429 ? 'Schwab says too many requests (429). Wait a minute and try again.'
  : `Schwab answered ${status}: ${String(body).slice(0, 200)}`;

export async function traderGet(secrets, pathname, params = {}) {
  if (!ALLOWED.some(r => r.test(pathname))) throw new Error(`Alphaline only reads from Schwab. ${pathname} is not allowed.`);
  const token = await auth.accessToken(secrets);
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!r.ok) throw new Error(explain(r.status, await r.text()));
  return r.json();
}

// Accounts as the trader sees them: a number to pick and the last four digits. The hash Schwab needs stays inside this file.
export async function listAccounts(secrets) {
  const list = await traderGet(secrets, '/trader/v1/accounts/accountNumbers');
  if (!Array.isArray(list) || !list.length) throw new Error('Schwab returned no accounts for this login.');
  return list.map((a, i) => ({ id: i + 1, label: '…' + String(a.accountNumber || '').slice(-4), hash: a.hashValue }));
}
export const publicAccounts = list => list.map(({ id, label }) => ({ id, label }));

export function pickAccount(accounts, choice) {
  if (choice == null || choice === '') {
    if (accounts.length === 1) return accounts[0];
    throw new Error(`You have ${accounts.length} Schwab accounts (${accounts.map(a => `${a.id}: ${a.label}`).join(', ')}). Say which one.`);
  }
  const c = String(choice).replace('…', '').trim();
  const hit = accounts.find(a => String(a.id) === c) || accounts.find(a => a.label.endsWith(c) && c.length >= 3);
  if (!hit) throw new Error(`No Schwab account matches "${choice}". Choose one of: ${accounts.map(a => `${a.id}: ${a.label}`).join(', ')}.`);
  return hit;
}

// start and end are New York dates (YYYY-MM-DD), both included.
export function windows(start, end) {
  const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  if (!ok(start) || !ok(end)) throw new Error('Give a start and an end date like 2026-08-01.');
  if (start > end) throw new Error('The start date is after the end date.');
  const day = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000);
  const back = n => { const d = new Date(n * 86400000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
  const out = [];
  for (let a = day(start); a <= day(end); a += MAX_WINDOW_DAYS) {
    const b = Math.min(a + MAX_WINDOW_DAYS - 1, day(end));
    out.push({ from: back(a), to: back(b), startDate: new Date((parseTime(`${back(a)} 00:00`)) * 1000).toISOString(), endDate: new Date((parseTime(`${back(b)} 23:59`) + 59) * 1000).toISOString() });
  }
  return out;
}

export async function fetchTransactions(secrets, account, start, end) {
  const seen = new Map();
  for (const w of windows(start, end)) {
    const list = await traderGet(secrets, `/trader/v1/accounts/${encodeURIComponent(account.hash)}/transactions`, { types: 'TRADE', startDate: w.startDate, endDate: w.endDate });
    if (!Array.isArray(list)) throw new Error('Schwab returned something that is not a list of transactions.');
    for (const t of list) seen.set(t.activityId ?? `${t.time}:${seen.size}`, t); // windows can touch: one activityId counts once
  }
  return [...seen.values()];
}

// --- transactions -> fills (the shape lib/roundtrips.js reads) ---
const SHARES = new Set(['EQUITY', 'ETF', 'COLLECTIVE_INVESTMENT']);
export function parseSchwabTime(v) {
  const s = String(v || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function transactionsToFills(txns) {
  const fills = [], skipped = { options: 0, futures: 0, other: 0, examples: [] }, unreadable = [];
  const skip = (kind, why) => { skipped[kind]++; if (skipped.examples.length < 4) skipped.examples.push(why); };
  const optLegs = []; // option legs are grouped after the loop: a vertical is two legs of one order in one second (two transactions, or two legs of one)
  for (const t of txns) {
    if (t.type && t.type !== 'TRADE') continue;
    if (t.status && t.status !== 'VALID') { skip('other', `${t.status} transaction ${t.activityId}`); continue; }
    const items = t.transferItems || [];
    const legs = items.filter(i => (i.instrument || {}).assetType && i.instrument.assetType !== 'CURRENCY');
    const fee = items.filter(i => (i.instrument || {}).assetType === 'CURRENCY').reduce((s, i) => s + Math.abs(Number(i.cost) || 0), 0);
    if (!legs.length) { unreadable.push(`transaction ${t.activityId} has no trade leg`); continue; }
    const sec = parseSchwabTime(t.time);
    if (sec == null) { unreadable.push(`transaction ${t.activityId} has an unreadable time`); continue; }
    const e = etParts(sec), time = `${String(e.h).padStart(2, '0')}:${String(e.mi).padStart(2, '0')}:${String(e.s).padStart(2, '0')}`;
    legs.forEach((leg, idx) => {
      const ins = leg.instrument, kind = ins.assetType;
      const isFuture = kind === 'FUTURE';
      if (kind === 'OPTION') {
        // The contract comes from the OCC symbol (root, yymmdd, C or P, strike x 1000); the separate fields are the fallback.
        const occ = parseOCC(ins.symbol);
        const c = occ || (ins.underlyingSymbol && ins.strikePrice != null && ins.putCall && ins.expirationDate && /^\d{4}-\d{2}-\d{2}/.test(ins.expirationDate)
          ? { underlying: String(ins.underlyingSymbol).replace(/^\$/, '').toUpperCase(), expiry: ins.expirationDate.slice(0, 10), strike: Number(ins.strikePrice), type: String(ins.putCall).toUpperCase() === 'CALL' ? 'CALL' : 'PUT' } : null);
        const q = Number(leg.amount), pr = Number(leg.price);
        if (!c) { skip('options', `${ins.symbol || 'option'} (no contract details)`); return; }
        if (!(Math.abs(q) > 0) || !(pr > 0)) { unreadable.push(`transaction ${t.activityId} has an option leg with no quantity or price`); return; }
        const key = legs.filter(l => (l.instrument || {}).assetType === 'OPTION').length > 1 ? `txn:${t.activityId}` : t.orderId ? `order:${t.orderId}|${sec}` : `solo:${t.activityId}`;
        optLegs.push({ key, side: q > 0 ? 'buy' : 'sell', qty: Math.abs(q), price: pr, ...c, fee: idx === 0 ? fee : 0, e, time, ref: t.activityId != null ? String(t.activityId) : null,
          effect: leg.positionEffect === 'OPENING' || leg.positionEffect === 'CLOSING' ? leg.positionEffect : null });
        return;
      }
      if (!SHARES.has(kind) && !isFuture) { skip('other', `${kind} ${ins.symbol || ''}`.trim()); return; }
      let fc = null;
      if (isFuture) { try { fc = futuresContract(ins.symbol); } catch { skip('futures', `${ins.symbol} (contract not in the table)`); return; } }
      const signed = Number(leg.amount), price = Number(leg.price);
      if (!ins.symbol || !(Math.abs(signed) > 0) || !(price > 0)) { unreadable.push(`transaction ${t.activityId} has a leg with no symbol, quantity or price`); return; }
      const effect = leg.positionEffect === 'OPENING' || leg.positionEffect === 'CLOSING' ? leg.positionEffect : null; // AUTOMATIC and UNKNOWN tell us nothing
      // Futures: tradeDate is the exchange session. Only its date text is read (so it is right whether Schwab writes midnight in UTC or in New York);
      // a value more than a few days from the clock date is ignored. The real clock time stays the ordering key.
      const session = isFuture ? sessionOr(/^\d{4}-\d{2}-\d{2}/.test(String(t.tradeDate || '')) ? String(t.tradeDate).slice(0, 10) : null, e.date) : e.date;
      fills.push({ date: e.date, time, sessionDate: session, symbol: fc ? fc.contract : String(ins.symbol).toUpperCase(), side: signed > 0 ? 'buy' : 'sell', qty: Math.abs(signed), price,
        fees: idx === 0 ? Math.round(fee * 100) / 100 : 0, multiplier: fc ? fc.multiplier : 1, kind: isFuture ? 'future' : 'stock', micro: fc ? fc.micro : false, ref: t.activityId != null ? String(t.activityId) : null, effect });
    });
  }
  const groups = new Map();
  for (const l of optLegs) (groups.get(l.key) || groups.set(l.key, []).get(l.key)).push(l);
  for (const g of groups.values()) {
    let u;
    if (g.length === 1) u = { kind: 'single', side: g[0].side, qty: g[0].qty, price: g[0].price, underlying: g[0].underlying, expiry: g[0].expiry, strikes: [g[0].strike], type: g[0].type,
      label: optionLabel({ underlying: g[0].underlying, expiry: g[0].expiry, strikes: [g[0].strike], type: g[0].type }) };
    else if (g.length === 2) u = pairVertical(g[0], g[1]);
    else u = { unsupported: `a ${g.length}-leg order (condor, butterfly or similar)` };
    if (!u || u.unsupported) { skip('options', `${g[0].underlying} ${g[0].expiry} (${u ? u.unsupported : 'unreadable'}: not read yet)`); continue; }
    const effects = new Set(g.map(l => l.effect));
    fills.push({ date: g[0].e.date, time: g[0].time, sessionDate: g[0].e.date, symbol: u.label, side: u.side, qty: u.qty, price: u.price, fees: Math.round(g.reduce((a, l) => a + l.fee, 0) * 100) / 100,
      multiplier: 100, kind: 'option', optionKind: u.kind, underlying: u.underlying, expiry: u.expiry, ref: g[0].ref, effect: effects.size === 1 ? g[0].effect : null });
  }
  return { fills, skipped, unreadable };
}

// The whole feeder: account, dates in, parsed fills out. `secrets` and `fetchTransactionsFn` are passed in so tests never touch the network.
export async function loadSchwabFills({ secrets, account, start, end }) {
  const accounts = await listAccounts(secrets);
  const acct = pickAccount(accounts, account);
  const txns = await fetchTransactions(secrets, acct, start, end);
  return { format: 'schwab', account: acct.label, transactions: txns.length, asOf: end, ...transactionsToFills(txns) }; // end = the last day asked for: options are only inferred expired before it
}
