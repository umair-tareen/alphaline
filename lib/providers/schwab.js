// Charles Schwab Market Data API (the same account as thinkorswim).
// Needs an approved app at developer.schwab.com and a login with: npm run schwab-login
// (Trade history uses a different Schwab app and login: see lib/schwab-trader.js.)
import { aggregate } from '../aggregate.js';
import { makeAuth } from '../schwab-auth.js';

export const label = 'Schwab / thinkorswim';
const auth = makeAuth({ secretKey: 'schwab', tokenName: 'schwab-token.json', loginCmd: 'npm run schwab-login' });
export const exchangeToken = auth.exchangeToken;

const PARAMS = {
  '5m': 'periodType=day&period=5&frequencyType=minute&frequency=5',
  '15m': 'periodType=day&period=10&frequencyType=minute&frequency=15',
  '1h': 'periodType=day&period=10&frequencyType=minute&frequency=30',
  '1d': 'periodType=year&period=1&frequencyType=daily&frequency=1',
};

export async function getBars(symbol, tf, secrets) {
  const token = await auth.accessToken(secrets);
  const url = `https://api.schwabapi.com/marketdata/v1/pricehistory?symbol=${encodeURIComponent(symbol)}&${PARAMS[tf]}&endDate=${Date.now()}&needExtendedHoursData=${tf === '1d' ? 'false' : 'true'}`;
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Schwab answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const bars = (j.candles || []).map(c => ({ time: Math.floor(c.datetime / 1000), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 }));
  return tf === '1h' ? aggregate(bars, 3600) : bars;
}
