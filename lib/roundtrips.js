// Round-trip engine: turns raw fills (buy or sell, quantity, price, time) into whole trades, from flat to flat.
// Broker-agnostic and pure: no files, no clock. Statement parsers (lib/statements.js) feed it.
// A trade starts when a symbol goes from no position to a position and ends when it is flat again.
// Scale-ins and partial exits stay inside one trade. A fill that crosses zero (long to short in one fill) is split:
// the part that flattens the old position closes it, the rest opens a new trade, and the fill's fees are split to match.
// Money maths uses a per-fill multiplier (1 for shares) so futures can be added later without changing the engine.

const num = v => (Number.isFinite(v) ? v : 0);
const r2 = v => Math.round(v * 100) / 100;
const r6 = v => Math.round(v * 1e6) / 1e6;

// fills: [{ date: 'YYYY-MM-DD', time: 'HH:MM:SS', symbol, side: 'buy'|'sell', qty (>0), price, fees (>=0), multiplier?, ref?, seq?, sessionDate?, kind? }]
// date and time are the real New York clock and are the ONLY thing used for ordering. sessionDate (futures: the exchange's trade date, so an
// evening fill belongs to the next day's session) is carried along for dating the journal row and never used for ordering.
// Options: kind 'option', plus expiry and underlying, carried to the trade. A fill with synthetic: 'expiry' is the importer's own close at $0 for
// a contract that passed its expiry with no closing trade. It is the ONLY fill allowed a price of 0; every parsed fill still needs price > 0.
// Optional effect: 'OPENING' or 'CLOSING' when the broker says which. It settles the question a bare sale cannot answer:
// a CLOSING fill with nothing open is a sale of something held before the data starts (reported as an orphan, never turned into a short),
// and an OPENING sale is a confirmed short.
// Order: date and time, then ref, then the order in the file.
export function sortFills(fills) {
  return fills.map((f, i) => ({ ...f, seq: f.seq ?? i }))
    .sort((a, b) => (a.date + 'T' + a.time).localeCompare(b.date + 'T' + b.time) || String(a.ref ?? '').localeCompare(String(b.ref ?? ''), 'en', { numeric: true }) || a.seq - b.seq);
}

export function buildRoundTrips(fills) {
  const sorted = sortFills(fills);
  const bySymbol = new Map();
  for (const f of sorted) (bySymbol.get(f.symbol) || bySymbol.set(f.symbol, []).get(f.symbol)).push(f);

  const trips = [], open = [], warnings = [], orphans = [];
  for (const [symbol, list] of bySymbol) {
    let pos = 0, trip = null, firstFillOfSymbol = true;
    for (const f of list) {
      if (!(f.qty > 0) || !(f.price > 0 || (f.synthetic === 'expiry' && f.price === 0))) { warnings.push(`Ignored a ${symbol} fill with quantity ${f.qty} and price ${f.price}.`); continue; }
      const mult = f.multiplier ?? 1, sign = f.side === 'buy' ? 1 : -1, effect = f.effect === 'OPENING' || f.effect === 'CLOSING' ? f.effect : null;
      let remaining = f.qty;
      while (remaining > 1e-9) {
        if (Math.abs(pos) < 1e-9) {
          pos = 0;
          if (effect === 'CLOSING') { orphans.push({ symbol, side: f.side, qty: r6(remaining), at: `${f.date}T${f.time}` }); firstFillOfSymbol = false; remaining = 0; break; }
          trip = { symbol, side: sign > 0 ? 'long' : 'short', opens: [], closes: [], fees: 0, openedAt: `${f.date}T${f.time}`, openedSession: f.sessionDate || f.date, multiplier: mult, kind: f.kind || 'stock', expiry: f.expiry || null, underlying: f.underlying || null, expired: false,
            // A short that opens the file's first fill for this symbol may really be a sale of shares bought before the export started.
            mayBeExistingHolding: sign < 0 && firstFillOfSymbol && effect == null, refs: [] };
        }
        firstFillOfSymbol = false;
        const adding = pos === 0 || Math.sign(pos) === sign;
        const take = adding ? remaining : Math.min(remaining, Math.abs(pos));
        const fee = num(f.fees) * (take / f.qty);
        (adding ? trip.opens : trip.closes).push({ qty: take, price: f.price });
        trip.fees += fee; if (f.ref != null) trip.refs.push(f.ref);
        pos += sign * take; remaining -= take;
        trip.closedAt = `${f.date}T${f.time}`; trip.closedSession = f.sessionDate || f.date;
        if (!adding && f.synthetic === 'expiry') trip.expired = true;
        if (!adding && Math.abs(pos) < 1e-9) { pos = 0; trips.push(finish(trip)); trip = null; }
      }
    }
    if (trip && Math.abs(pos) > 1e-9) open.push({ symbol, side: trip.side, qty: r6(Math.abs(pos)), since: trip.openedAt, kind: trip.kind, expiry: trip.expiry, multiplier: trip.multiplier });
  }
  trips.sort((a, b) => a.closedAt.localeCompare(b.closedAt) || a.openedAt.localeCompare(b.openedAt) || a.symbol.localeCompare(b.symbol));
  return { trips, open, warnings, orphans };
}

function finish(t) {
  const sum = (a, k) => a.reduce((s, x) => s + x[k], 0);
  const openQty = sum(t.opens, 'qty'), closeQty = sum(t.closes, 'qty');
  const openValue = t.opens.reduce((s, x) => s + x.qty * x.price, 0), closeValue = t.closes.reduce((s, x) => s + x.qty * x.price, 0);
  const gross = (t.side === 'long' ? closeValue - openValue : openValue - closeValue) * t.multiplier;
  const minutes = (new Date(t.closedAt + 'Z') - new Date(t.openedAt + 'Z')) / 60000;
  return {
    symbol: t.symbol, side: t.side, shares: r6(openQty), entry: r6(openValue / openQty), exit: r6(closeValue / closeQty),
    gross: r2(gross), fees: r2(t.fees), net: r2(gross - t.fees), openedAt: t.openedAt, closedAt: t.closedAt, holdMinutes: Math.round(minutes),
    multiplier: t.multiplier, kind: t.kind, expiry: t.expiry, underlying: t.underlying, expired: t.expired, openedSession: t.openedSession, closedSession: t.closedSession,
    fills: t.opens.length + t.closes.length, scaledIn: t.opens.length > 1, partialExits: t.closes.length > 1, mayBeExistingHolding: t.mayBeExistingHolding, refs: t.refs,
  };
}
