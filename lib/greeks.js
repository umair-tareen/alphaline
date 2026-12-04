// Greeks and implied volatility for ONE option (a single call or put), calculated by code from numbers you supply. Black-Scholes, so it
// treats the option as European: early exercise is ignored and dividends only enter through divYield. The idea of an options-greeks helper
// comes from staskh/trading_skills (MIT); this is the standard textbook formula, written here.
import { round, riskConfig } from './risk.js';

const pdf = x => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
// Standard normal CDF (Abramowitz and Stegun 26.2.17, error under 1e-7).
export function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = pdf(x) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

export function blackScholes({ type, spot, strike, years, rate, vol, divYield = 0 }) {
  const sq = vol * Math.sqrt(years), d1 = (Math.log(spot / strike) + (rate - divYield + vol * vol / 2) * years) / sq, d2 = d1 - sq;
  const dq = Math.exp(-divYield * years), dr = Math.exp(-rate * years), s = type === 'call' ? 1 : -1;
  return {
    price: s * (spot * dq * normCdf(s * d1) - strike * dr * normCdf(s * d2)),
    delta: s * dq * normCdf(s * d1),
    gamma: dq * pdf(d1) / (spot * sq),
    thetaPerDay: (-spot * dq * pdf(d1) * vol / (2 * Math.sqrt(years)) - s * rate * strike * dr * normCdf(s * d2) + s * divYield * spot * dq * normCdf(s * d1)) / 365,
    vegaPerPoint: spot * dq * pdf(d1) * Math.sqrt(years) / 100,
  };
}

// The volatility that makes the model match the market price, by bisection. Null when no volatility between 0.1% and 500% can.
export function impliedVol({ price, ...o }) {
  const at = vol => blackScholes({ ...o, vol }).price;
  let lo = 0.001, hi = 5;
  if (price < at(lo) - 1e-6 || price > at(hi) + 1e-6) return null;
  for (let i = 0; i < 100; i++) { const mid = (lo + hi) / 2; if (at(mid) > price) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

const day = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; };

export function optionGreeks({ type, spot, strike, expiry, days, price, vol, rate = 0.04, divYield = 0, asOf, cfg = riskConfig() }) {
  if (type !== 'call' && type !== 'put') throw new Error('type must be call or put');
  if (!(spot > 0) || !(strike > 0)) throw new Error('spot and strike must be positive');
  let left = days;
  if (left == null) {
    const e = day(expiry), a = day(asOf);
    if (e == null || a == null) throw new Error('Give days to expiry, or expiry and asOf as dates like 2026-08-28');
    left = e - a;
  }
  if (!(left > 0)) throw new Error('This needs at least one day to expiry. On expiry day the model breaks down, so it gives no greeks.');
  if (price == null && vol == null) throw new Error('Give the option price (to work out implied volatility) or a volatility such as 0.30');
  const base = { type, spot, strike, years: left / 365, rate, divYield };
  const sigma = vol ?? impliedVol({ ...base, price });
  if (sigma == null || !(sigma > 0)) throw new Error('No volatility fits that price. Check the price and the spot: it may be below the option value if exercised today, or stale.');
  const g = blackScholes({ ...base, vol: sigma });
  const premium = price ?? g.price;
  const perContract = premium * 100, budget = cfg.account.size * cfg.account.riskPct / 100;
  return {
    type, spot, strike, daysToExpiry: left, rate, divYield,
    impliedVol: price != null && vol == null ? round(sigma, 4) : null, volUsed: round(sigma, 4),
    modelPrice: round(g.price, 4), delta: round(g.delta, 4), gamma: round(g.gamma, 5), thetaPerDay: round(g.thetaPerDay, 4), vegaPerPoint: round(g.vegaPerPoint, 4),
    breakevenAtExpiry: round(type === 'call' ? strike + premium : strike - premium, 4),
    ifBought: { premiumPerContract: round(perContract), riskBudget: round(budget), contractsWithinBudget: Math.floor(budget / perContract),
      note: 'Counts the whole premium as the loss. This is for bought options only; a sold option can lose far more than its premium.' },
    notes: ['Black-Scholes treats the option as European: early exercise is ignored, and dividends only count through divYield.',
      'The answer is only as good as the spot and price you give. Delayed or demo prices give wrong greeks. Assumes a x100 contract.'],
  };
}
