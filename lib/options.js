// Option contracts for the import: reading a thinkorswim description or a Schwab OCC symbol into ONE single-leg contract with a stable label.
// Scope is deliberate: SINGLE options only. Every spread or strategy (vertical, condor, butterfly, calendar, diagonal, straddle, roll, covered,
// ratio, adjusted contracts) is reported by name and never imported leg by leg, because the legs of one spread would otherwise count as
// separate trades and skew win rate and the daily trade limit.
// The thinkorswim layout follows what simonro/Trading-Journal-AI (MIT) documents ("SOLD -4 AMD 100 (Weeklys) 22 MAY 26 430 CALL @9.50 CBOE").
// It has not been checked against a real export of yours.

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const MON_NAME = Object.keys(MONTHS);
const num = s => parseFloat(String(s).replace(/,/g, ''));
const strikeText = n => String(Math.round(n * 1000) / 1000);

export function optionLabel({ underlying, expiry, strike, type }) {
  const [y, m, d] = expiry.split('-');
  return `${underlying} ${d}${MON_NAME[+m - 1]}${y.slice(2)} ${strikeText(strike)}${type === 'CALL' ? 'C' : 'P'}`;
}

const MON = '(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
const AMT = '([\\d,]*\\.?\\d+)';
// Not anchored at the end: real lines carry an exchange name after the price (CBOE).
const SINGLE = new RegExp(`^(BOT|SOLD)\\s+[+-]?(\\d+)\\s+([A-Z][A-Z0-9.]*)\\s+(\\d+)\\s+(?:\\([^)]*\\)\\s+)?(\\d{1,2})\\s+${MON}\\s+(\\d{2})\\s+${AMT}\\s+(CALL|PUT)\\s+@\\s*${AMT}`, 'i');
// A named construct sits between the quantity and the ticker: "BOT +1 VERTICAL SPY 100 ...", "BOT +1 IRON CONDOR SPY 100 ...".
const NAMED = /^(?:BOT|SOLD)\s+[+-]?\d+\s+((?:[A-Z]+\s)+?)(?=[A-Z][A-Z0-9.]*\s+\d+\s)/i;
const SPREADISH = /\b(CALL|PUT)\b|VERTICAL|CONDOR|BUTTERFLY|STRADDLE|STRANGLE|CALENDAR|DIAGONAL|ROLL|COVERED|COMBO|RATIO/i;

const isoDate = (d, mon, yy) => `20${yy}-${String(MONTHS[mon.toUpperCase()]).padStart(2, '0')}-${String(+d).padStart(2, '0')}`;

// "28 AUG 26" (as the Exp column of Account Trade History prints it) -> 2026-08-28, or null.
export function tosExpiry(text) {
  const m = new RegExp(`(\\d{1,2})\\s+${MON}\\s+(\\d{2})`, 'i').exec(String(text || ''));
  return m ? isoDate(m[1], m[2], m[3]) : null;
}

// -> a single-leg unit, { unsupported: 'name' } for an option line this does not read, or null when the line is not an option at all.
export function parseTosOption(description) {
  const desc = String(description || '').trim();
  const m = SINGLE.exec(desc);
  if (m) {
    const [, act, qty, und, mult, d, mon, yy, strike, type, price] = m;
    const T = type.toUpperCase(), expiry = isoDate(d, mon, yy), underlying = und.toUpperCase();
    return { kind: 'single', side: act.toUpperCase() === 'BOT' ? 'buy' : 'sell', qty: +qty, price: num(price), multiplier: +mult, underlying, expiry,
      strike: num(strike), type: T, label: optionLabel({ underlying, expiry, strike: num(strike), type: T }) };
  }
  if (SPREADISH.test(desc)) {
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
