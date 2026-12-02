// Schwab login (OAuth) shared by the two Schwab APIs. Each API has its own app at developer.schwab.com and its own saved login:
//   market data  -> secrets.schwab        -> data/secrets/schwab-token.json
//   trader (read) -> secrets.schwabTrader  -> data/secrets/schwab-trader-token.json   (falls back to secrets.schwab if one app has both)
// Keys live in config.local.json and tokens in data/secrets. Neither is ever printed.
import path from 'node:path';
import { DATA, readJsonFile, writeJsonFile } from './config.js';

const TOKEN_URL = 'https://api.schwabapi.com/v1/oauth/token';

export function makeAuth({ secretKey, tokenName, loginCmd, fallbackKey = null }) {
  let refreshing = null;
  const tokenFile = () => path.join(DATA, 'secrets', tokenName);
  const creds = secrets => secrets?.[secretKey] || (fallbackKey && secrets?.[fallbackKey]) || {};

  async function exchangeToken(secrets, body) {
    const s = creds(secrets);
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${s.appKey}:${s.appSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    if (!r.ok) throw new Error(`Schwab login answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const t = await r.json();
    const now = Math.floor(Date.now() / 1000);
    const old = readJsonFile(tokenFile(), {});
    const saved = { ...old, ...t, expires_at: now + (t.expires_in || 1800), refresh_expires_at: body.grant_type === 'authorization_code' ? now + 7 * 86400 : old.refresh_expires_at };
    writeJsonFile(tokenFile(), saved);
    return saved;
  }

  async function accessToken(secrets) {
    const s = creds(secrets);
    if (!s.appKey || String(s.appKey).startsWith('PASTE')) throw new Error(`Add your Schwab app key and secret to config.local.json under "${secretKey}" (see SETUP.md).`);
    let t = readJsonFile(tokenFile(), null);
    if (!t) throw new Error(`Not logged in to Schwab yet. Run: ${loginCmd}`);
    const now = Math.floor(Date.now() / 1000);
    if (t.refresh_expires_at && t.refresh_expires_at < now) throw new Error(`Your Schwab login expired (Schwab asks every 7 days). Run: ${loginCmd}`);
    if (t.expires_at - 60 < now) {
      // Several requests can arrive at once; they all wait on one refresh instead of each starting their own.
      refreshing ||= exchangeToken(secrets, { grant_type: 'refresh_token', refresh_token: t.refresh_token }).finally(() => { refreshing = null; });
      t = await refreshing;
    }
    return t.access_token;
  }

  return { exchangeToken, accessToken, creds, tokenFile };
}
