// Glue between the Schwab feeder and the importer, shared by the desk page and the AI tools.
// account "@sample" reads the bundled synthetic transactions, so the whole flow can be tried with no Schwab login at all.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadSecrets } from './config.js';
import { listAccounts, publicAccounts, loadSchwabFills, transactionsToFills } from './schwab-trader.js';

export function loadSample() {
  const txns = JSON.parse(fs.readFileSync(path.join(ROOT, 'kit', 'sample-schwab-transactions.json'), 'utf8'));
  return { format: 'schwab', account: 'sample', transactions: txns.length, asOf: '2026-08-25', ...transactionsToFills(txns) }; // the practice history ends on 25 Aug 2026
}

export async function schwabParsed({ account, start, end, secrets = loadSecrets() }) {
  if (account === '@sample') return loadSample();
  return loadSchwabFills({ secrets, account, start, end });
}

export async function schwabAccounts(secrets = loadSecrets()) { return publicAccounts(await listAccounts(secrets)); }
