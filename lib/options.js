// Option contracts for the import: reading a thinkorswim description or a Schwab OCC symbol, and turning single legs and vertical spreads into
// ONE tradeable unit with a stable label. Scope is deliberate: single legs and verticals only. Every other construct (condor, butterfly,
// calendar, diagonal, straddle, roll, covered, adjusted contracts) is reported by name and never imported leg by leg, because four legs
// of one condor would otherwise count as four trades and skew win rate and the daily trade limit.
//
// A vertical is one unit keyed by its strikes in a fixed order: the in-the-money-most leg first (the LOWER strike for calls, the HIGHER strike for puts).
// The unit's action is the action on that leg. A debit spread is bought there and a credit spread is sold there, and closing either one is the
// opposite action on the same leg, so an open and its close always net, and a debit and a credit spread on the same strikes never do.
// The layout follows what simonro/Trading-Journal-AI (MIT) documents for thinkorswim ("BOT +1 VERTICAL MSFT 100 (Weeklys) 27 FEB 26 400/405 CALL @1.85")
// and what its Schwab adapter documents for Schwab. Neither has been checked against a real export of yours.

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const MON_NAME = Object.keys(MONTHS);
const num = s => parseFloat(String(s).replace(/,/g, ''));
const strikeText = n => String(Math.round(n * 1000) / 1000);

// The first leg of a vertical, in the label and in the action: lower call strike, higher put strike.
export const itmFirst = (a, b, type) => (type === 'CALL' ? (a <= b ? [a, b] : [b, a]) : (a >= b ? [a, b] : [b, a]));

export function optionLabel({ underlying, expiry, strikes, type }) {
  const [y, m, d] = expiry.split('-');
  return `${underlying} ${d}${MON_NAME[+m - 1]}${y.slice(2)} ${strikes.map(strikeText).join('/')}${type === 'CALL' ? 'C' : 'P'}`;
}

const MON = '(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
const AMT = '([\\d,]*\\.?\\d+)';
const HEAD = '^(BOT|SOLD)\\s+[+-]?(\\d+)\\s+';
// Not anchored at the end: real lines carry an exchange name after the price (CBOE).
const SINGLE = new RegExp(`${HEAD}([A-Z][A-Z0-9.]*)\\s+(\\d+)\\s+(?:\\([^)]*\\)\\s+)?(\\d{1,2})\\s+${MON}\\s+(\\d{2})\\s+${AMT}\\s+(CALL|PUT)\\s+@\\s*${AMT}`, 'i');
const VERTICAL = new RegExp(`${HEAD}VERTICAL\\s+([A-Z][A-Z0-9.]*)\\s+(\\d+)\\s+(?:\\([^)]*\\)\\s+)?(\\d{1,2})\\s+${MON}\\s+(\\d{2})\\s+${AMT}/${AMT}\\s+(CALL|PUT)\\s+@\\s*${AMT}`, 'i');
const NAMED = /^(?:BOT|SOLD)\s+[+-]?\d+\s+((?:[A-Z]+\s)+?)(?=[A-Z][A-Z0-9.]*\s+\d+\s)/i;

const isoDate = (d, mon, yy) => `20${yy}-${String(MONTHS[mon.toUpperCase()]).padStart(2, '0')}-${String(+d).padStart(2, '0')}`;

// -> a unit, { unsupported: 'name' } for an option line this does not read, or null when the line is not an option at all.
export function parseTosOption(description) {
  const desc = String(description || '').trim();
  let m = VERTICAL.exec(desc);
  if (m) {
    const [, act, qty, und, mult, d, mon, yy, s1, s2, type, price] = m;
    const printed = [num(s1), num(s2)], T = type.toUpperCase();
    if (printed[0] === printed[1]) return { unsupported: 'a spread with the same strike on both legs' };
    const [first, second] = itmFirst(printed[0], printed[1], T);
    const flipped = printed[0] !== first; // printed with the less-in-the-money leg first: the action applies to that leg, so the unit's action is the opposite
    const bought = act.toUpperCase() === 'BOT';
    return { kind: 'vertical', side: (bought !== flipped) ? 'buy' : 'sell', qty: +qty, price: num(price), multiplier: +mult, underlying: und.toUpperCase(), expiry: isoDate(d, mon, yy),
      strikes: [first, second], type: T, label: optionLabel({ underlying: und.toUpperCase(), expiry: isoDate(d, mon, yy), strikes: [first, second], type: T }) };
  }
  m = SINGLE.exec(desc);
  if (m) {
    const [, act, qty, und, mult, d, mon, yy, strike, type, price] = m;
    const T = type.toUpperCase();
    return { kind: 'single', side: act.toUpperCase() === 'BOT' ? 'buy' : 'sell', qty: +qty, price: num(price), multiplier: +mult, underlying: und.toUpperCase(), expiry: isoDate(d, mon, yy),
      strikes: [num(strike)], type: T, label: optionLabel({ underlying: und.toUpperCase(), expiry: isoDate(d, mon, yy), strikes: [num(strike)], type: T }) };
  }
  if (/\b(CALL|PUT)\b|VERTICAL|CONDOR|BUTTERFLY|STRADDLE|STRANGLE|CALENDAR|DIAGONAL|ROLL|COVERED|COMBO|RATIO/i.test(desc)) {
    const n = NAMED.exec(desc);
    return { unsupported: n ? n[1].trim().toLowerCase() : 'a multi-leg or adjusted option' };
  }
  return null;
}

// "SPY   260904C00645000" -> parts. Null if it is not an OCC symbol.
export function parseOCC(symbol) {
  const m = /^([A-Z][A-Z0-9.]{0,5})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(symbol || '').toUpperCase().replace(/\s+/g, ' ').replace(/^([A-Z][A-Z0-9.]*) (?=\d{6}[CP])/, '$1'));
  if (!m) return null;
  return { underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, strike: parseInt(m[6], 10) / 1000, type: m[5] === 'C' ? 'CALL' : 'PUT' };
}

// Two Schwab single-leg option fills of one order and second -> one vertical unit, or { unsupported } / null.
// a and b: { side: 'buy'|'sell', qty, price, underlying, expiry, strike, type }
export function pairVertical(a, b) {
  if ((a.underlying !== b.underlying) || a.expiry !== b.expiry || a.type !== b.type) return { unsupported: 'legs on different expiries, types or underlyings (a calendar, diagonal or combo)' };
  if (a.qty !== b.qty) return { unsupported: 'legs with different quantities (a ratio spread)' };
  if (a.strike === b.strike) return { unsupported: 'two legs at the same strike' };
  if (a.side === b.side) return { unsupported: 'two legs both bought or both sold (not a vertical)' };
  const [firstStrike, secondStrike] = itmFirst(a.strike, b.strike, a.type);
  const first = a.strike === firstStrike ? a : b, second = first === a ? b : a;
  return { kind: 'vertical', side: first.side, qty: a.qty, price: Math.round(Math.abs(first.price - second.price) * 1e5) / 1e5, underlying: a.underlying, expiry: a.expiry, strikes: [firstStrike, secondStrike], type: a.type,
    label: optionLabel({ underlying: a.underlying, expiry: a.expiry, strikes: [firstStrike, secondStrike], type: a.type }) };
}
