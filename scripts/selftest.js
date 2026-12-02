// Starts the MCP server like Claude would and calls each tool once.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const symbol = process.argv[2] || 'SPY';
const client = new Client({ name: 'selftest', version: '0.1.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp.js'] }));
const { tools } = await client.listTools();
console.log('tools:', tools.map(t => t.name).join(', '));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = r.content[0].text;
  console.log(`\n--- ${name}${r.isError ? ' (ERROR)' : ''}\n` + (t.length > 900 ? t.slice(0, 900) + ' …' : t));
  if (r.isError) process.exitCode = 1;
  return t;
};
await call('rules_get');
await call('chart_get_bars', { symbol, timeframe: '5m', limit: 10 });
const L = JSON.parse(await call('chart_levels', { symbol }));
await call('chart_auto_mark', { symbol });
await call('chart_draw_level', { symbol, price: L.prior.high, label: 'Selftest level', kind: 'resistance' });
await call('chart_clear', { symbol, source: 'ai' });
await call('news_get', { symbols: [symbol] });
await call('scan_watchlist', { symbols: [symbol, 'QQQ', 'AAPL'] });
await call('journal_get', { which: 'sample' });
await call('risk_size', { entry: 100, stop: 98 });

// Risk tools: known answers on the fictional practice week (never the trader's own journal).
const must = (ok, msg) => { if (!ok) { console.log('FAILED CHECK: ' + msg); process.exitCode = 1; } else console.log('check ok: ' + msg); };
const J = async (name, args) => JSON.parse(await call(name, args));
const st = await J('journal_stats', { which: 'sample' });
must(st.trades === 10 && st.totalR === 0 && st.ruleBreaks === 4 && st.rLostOnBreaks === -6.3, 'journal_stats: 10 trades, 0R, 4 rule breaks costing -6.3R');
const b5 = await J('circuit_breaker', { which: 'sample', asOf: '2026-01-05' });
must(b5.recommendation === 'HALTED' && b5.rules.some(r => r.id === 'losing_streak') && b5.rules.some(r => r.id === 'max_trades'), 'circuit_breaker: Jan 5 is halted (3 trades, two losses in a row)');
const b6 = await J('circuit_breaker', { which: 'sample', asOf: '2026-01-06' });
must(b6.recommendation === 'TRADING_ALLOWED', 'circuit_breaker: Jan 6 is allowed again');
const dg = await J('weekly_digest', { which: 'sample', asOf: '2026-01-09' });
must(dg.mistakes.find(m => m.id === 'rule_break')?.totalR === -6.3 && dg.mistakes.find(m => m.id === 'reentry_after_loss')?.trades === 1, 'weekly_digest: rule breaks -6.3R, one re-entry after a loss');
const es = await J('futures_size', { symbol: 'ES', entry: 5000, stop: 4990 });
must(es.contracts === 0 && es.tryMicro?.symbol === 'MES' && es.tryMicro.contracts === 2, 'futures_size: ES at $10k and 1% is 0 contracts, suggests MES (2)');
const mes = await J('futures_size', { symbol: 'MES', entry: 5000, stop: 4990 });
must(mes.contracts === 2 && mes.riskAtThatSize === 100, 'futures_size: MES sizes to 2 contracts risking $100');
const big = await J('risk_size', { entry: 500, stop: 499.5 });
must(big.shares === 20 && /account can only buy 20/.test(big.note || ''), 'risk_size: never more shares than the account can buy, and says so');
const lk = await J('leak_finder', { which: 'quarter' });
must(lk.enough && lk.leaks[0]?.id === 'trade_no:4th-6th' && lk.leaks[0].confidence === 'solid', 'leak_finder: the practice quarter shows the 4th-6th trade of the day as a clear leak');
const lk2 = await J('leak_finder', { which: 'sample' });
must(lk2.enough === false, 'leak_finder: says it needs more trades when there are only 10');
const imp = await J('journal_import', { file: '@sample' });
must(imp.tradesFound === 7 && imp.skipped.options === 1 && imp.skipped.futures === 1 && imp.oneR.dollars > 0, 'journal_import: the bundled statement previews 7 trades, skips 1 options and 1 futures line');
await call('futures_specs');
await call('market_breadth');
await call('risk_today', { which: 'sample', asOf: '2026-01-05' });
const gate = await J('pretrade_gate', { symbol: 'QQQ', entry: 504, stop: 503, shares: 10, entryMatchesRules: true, stopAtChartLevel: true, which: 'sample', asOf: '2026-01-05', log: false });
must(gate.decision === 'NO_GO', 'pretrade_gate: blocked on a day the breaker has halted');
const gate2 = await J('pretrade_gate', { symbol: 'QQQ', entry: 504, stop: 503, shares: 10, which: 'mine', log: false });
must(gate2.decision !== 'GO', 'pretrade_gate: never GO while the trader has not answered the two judgment checks');
await client.close();
