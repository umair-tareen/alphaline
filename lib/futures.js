// Futures position sizing: contracts from your stop, using each contract's multiplier and tick size.
// Adapted from futures-position-sizer in tradermonty/claude-trading-skills (MIT, Copyright (c) 2026 TraderMonty).
// The 23 standard contracts and their multipliers and tick sizes come from that project, whose table was checked
// against exchange contract-spec pages on 2026-07-17. They are re-keyed here to the tickers traders type (RTY, 6E, 6B...).
// The micro contracts (MES, MNQ, MYM, M2K, MGC, MCL) came from search summaries of CME pages on 2026-12-01; the CME pages themselves
// could not be opened that day, so MICRO_NOTE says so. Check any contract with your broker before you size a real trade.
// Rounding is always DOWN, a stop is required, and a stop closer than one tick is refused.

export const MICRO_NOTE = 'Micro contract specs were taken from search summaries of CME Group pages, not read from the pages themselves. Confirm them with your broker.';

const S = (name, multiplier, tick, exchange, micro = null) => ({ name, multiplier, tickSize: tick, tickValue: multiplier * tick, exchange, micro });

export const SPECS = {
  ES: S('E-mini S&P 500', 50, 0.25, 'CME', 'MES'),
  NQ: S('E-mini Nasdaq-100', 20, 0.25, 'CME', 'MNQ'),
  YM: S('E-mini Dow ($5)', 5, 1, 'CBOT', 'MYM'),
  RTY: S('E-mini Russell 2000', 50, 0.1, 'CME', 'M2K'),
  VX: S('Cboe VIX futures', 1000, 0.05, 'CFE'),
  ZT: S('2-Year Treasury Note', 2000, 0.00390625, 'CBOT'),
  ZF: S('5-Year Treasury Note', 1000, 0.0078125, 'CBOT'),
  ZN: S('10-Year Treasury Note', 1000, 0.015625, 'CBOT'),
  ZB: S('30-Year Treasury Bond', 1000, 0.03125, 'CBOT'),
  DX: S('US Dollar Index (ICE)', 1000, 0.005, 'ICE'),
  '6E': S('Euro FX', 125000, 0.00005, 'CME'),
  '6J': S('Japanese Yen', 12500000, 0.0000005, 'CME'),
  '6B': S('British Pound', 62500, 0.0001, 'CME'),
  '6A': S('Australian Dollar', 100000, 0.00005, 'CME'),
  '6C': S('Canadian Dollar', 100000, 0.00005, 'CME'),
  '6S': S('Swiss Franc', 125000, 0.00005, 'CME'),
  GC: S('Gold', 100, 0.1, 'COMEX', 'MGC'),
  SI: S('Silver', 5000, 0.005, 'COMEX'),
  HG: S('Copper', 25000, 0.0005, 'COMEX'),
  PL: S('Platinum', 50, 0.1, 'NYMEX'),
  CL: S('WTI Crude Oil', 1000, 0.01, 'NYMEX', 'MCL'),
  NG: S('Henry Hub Natural Gas', 10000, 0.001, 'NYMEX'),
  BTC: S('Bitcoin', 5, 5, 'CME'),
  // Micro contracts (see MICRO_NOTE)
  MES: S('Micro E-mini S&P 500', 5, 0.25, 'CME'),
  MNQ: S('Micro E-mini Nasdaq-100', 2, 0.25, 'CME'),
  MYM: S('Micro E-mini Dow', 0.5, 1, 'CBOT'),
  M2K: S('Micro E-mini Russell 2000', 5, 0.1, 'CME'),
  MGC: S('Micro Gold (10 oz)', 10, 0.1, 'COMEX'),
  MCL: S('Micro WTI Crude (100 bbl)', 100, 0.01, 'NYMEX'),
};

const ALIASES = { QR: 'RTY', EUR: '6E', E6: '6E', JPY: '6J', J6: '6J', GBP: '6B', B6: '6B', AUD: '6A', A6: '6A', CAD: '6C', D6: '6C', CHF: '6S', S6: '6S', BT: 'BTC' };

export function resolveSymbol(sym) {
  const raw = String(sym || '').trim().toUpperCase().replace(/^\//, '');
  const direct = s => (SPECS[s] ? s : ALIASES[s] && SPECS[ALIASES[s]] ? ALIASES[s] : null);
  const hit = direct(raw) || direct(raw.replace(/[FGHJKMNQUVXZ]\d{1,2}$/, '')); // ESZ6 or ESZ26 -> ES
  if (hit) return hit;
  throw new Error(`Unknown futures symbol "${sym}". Known: ${Object.keys(SPECS).join(', ')}`);
}

export function listSpecs() {
  return Object.entries(SPECS).map(([symbol, s]) => ({ symbol, name: s.name, exchange: s.exchange, dollarsPerPoint: s.multiplier, tickSize: s.tickSize, tickValue: Math.round(s.tickValue * 1e6) / 1e6, micro: s.micro }));
}

const r2 = v => Math.round(v * 100) / 100;

export function sizeFutures({ symbol, entry, stop, account, riskPct, contractsFit = true }) {
  const sym = resolveSymbol(symbol), spec = SPECS[sym];
  if (!(Number.isFinite(entry) && Number.isFinite(stop))) throw new Error('Entry and stop are required');
  const dist = Math.abs(entry - stop);
  const ticks = Math.round(dist / spec.tickSize);
  if (ticks < 1) throw new Error(`The stop must be at least one tick (${spec.tickSize}) away from the entry. A stop is required.`);
  const warnings = [];
  const onGrid = p => Math.abs(p / spec.tickSize - Math.round(p / spec.tickSize)) < 1e-6;
  if (!onGrid(entry) || !onGrid(stop)) warnings.push(`Entry or stop is not on a ${spec.tickSize} tick. Prices were rounded to the nearest tick for the risk math.`);
  const riskPerContract = ticks * spec.tickValue;
  const budget = account * (riskPct / 100);
  let contracts = Math.floor(budget / riskPerContract);
  while (contracts > 0 && contracts * riskPerContract > budget + 1e-9) contracts--; // never above the budget
  const out = {
    symbol: sym, name: spec.name, direction: stop < entry ? 'long' : 'short', entry, stop,
    ticksToStop: ticks, pointsToStop: Math.round(ticks * spec.tickSize * 1e6) / 1e6, riskPerContract: r2(riskPerContract),
    riskBudget: r2(budget), contracts, riskAtThatSize: r2(contracts * riskPerContract),
  };
  if (contracts === 0) {
    out.sizingStatus = 'TOO_SMALL';
    let msg = `One ${sym} contract risks $${r2(riskPerContract)} with this stop, but your budget is $${r2(budget)} (${riskPct}% of $${account}). That is zero contracts: it is never rounded up to 1.`;
    if (spec.micro && SPECS[spec.micro]) {
      const m = SPECS[spec.micro], mr = ticks * m.tickValue, mc = Math.floor(budget / mr + 1e-9);
      msg += ` ${spec.micro} (the micro, $${m.tickValue} a tick) risks $${r2(mr)} per contract here, which sizes to ${mc} contract${mc === 1 ? '' : 's'}.`;
      out.tryMicro = { symbol: spec.micro, riskPerContract: r2(mr), contracts: mc };
    } else msg += ' Use a closer stop, a bigger risk budget, or skip it.';
    out.message = msg;
  } else out.sizingStatus = 'SIZED';
  if (riskPct > 2) warnings.push(`${riskPct}% risk per trade is high. Most rule sets use 1% or less.`);
  if (warnings.length) out.warnings = warnings;
  out.note = 'Calculated by code from the contract multiplier and tick size. Confirm the contract with your broker before using it.';
  return out;
}

// A contract as a statement or broker prints it ('/ESU26', '/NQU26:XCME', 'MESU26') -> what the import needs to turn points into dollars.
// The full contract (ESU26) is kept as the trade key so a roll never merges two contracts. An unknown root throws: no multiplier is ever guessed.
export function futuresContract(raw) {
  const contract = String(raw || '').trim().toUpperCase().replace(/^\//, '').split(':')[0];
  if (!/^[A-Z0-9]{1,8}$/.test(contract)) throw new Error(`unreadable futures symbol "${raw}"`);
  const root = resolveSymbol(contract); // throws "Unknown futures symbol" for a root the table does not have
  const s = SPECS[root];
  return { contract, root, multiplier: s.multiplier, micro: Object.values(SPECS).some(x => x.micro === root), name: s.name };
}
