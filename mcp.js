// MCP server: lets your own Claude or Codex read the chart and draw on it. Read-only toward your broker:
// there are no order tools here, on purpose.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ensureDirs, loadConfig } from './lib/config.js';
import { getBars, providerInfo, listProviders } from './lib/bars.js';
import { addDrawing, listDrawings, removeDrawing, clearDrawings } from './lib/store.js';
import { autoMark, levelsFor, setFocus, readBrief, saveBrief, readRules } from './lib/desk.js';
import { getNews } from './lib/news.js';
import { fmtET, parseTime } from './lib/time.js';
import { loadIndicators, updateIndicators, CUSTOM_DIR } from './lib/indicators.js';
import { scanList } from './lib/scan.js';
import { listAlerts, addAlert, removeAlert } from './lib/alerts.js';
import { readJournal, addTrade, sizePosition, journalRows, journalStats } from './lib/journal.js';
import { circuitBreaker } from './lib/breaker.js';
import { riskToday } from './lib/exposure.js';
import { runGate } from './lib/gate.js';
import { sizeFutures, listSpecs, MICRO_NOTE } from './lib/futures.js';
import { getBreadth } from './lib/breadth.js';
import { weeklyDigest } from './lib/digest.js';
import { leakFinder } from './lib/leaks.js';
import { previewImport, commitImport, readStatementFile, listStatementFiles, TIME_ZONES } from './lib/importer.js';
import { schwabParsed, schwabAccounts } from './lib/schwab-import.js';
import { riskConfig } from './lib/risk.js';
import { todayET } from './lib/time.js';
import { optionGreeks } from './lib/greeks.js';

ensureDirs();
const server = new McpServer({ name: 'alphaline', version: '0.1.0' });
// --morning: the unattended morning run reads news headlines, so it only gets the read and draw tools, whatever AI runs it.
const MORNING_TOOLS = new Set(['rules_get', 'brief_get', 'news_get', 'chart_get_bars', 'chart_levels', 'chart_list_drawings', 'chart_auto_mark',
  'chart_draw_level', 'chart_draw_zone', 'chart_add_note', 'chart_focus', 'scan_watchlist', 'indicator_list', 'data_sources', 'brief_save']);
if (process.argv.includes('--morning')) { const add = server.tool.bind(server); server.tool = (name, ...rest) => (MORNING_TOOLS.has(name) ? add(name, ...rest) : undefined); }
const text = v => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const wrap = fn => async args => { try { return text(await fn(args)); } catch (e) { return { ...text('Error: ' + e.message), isError: true }; } };
const Sym = z.string().describe('Ticker, e.g. SPY');
const TF = z.enum(['5m', '15m', '1h', '4h', '1d']);
const Color = z.string().optional().describe('Optional CSS colour; leave empty to use the colour for the kind');
const Suggest = z.boolean().default(false).describe('true = show as a suggestion the trader can Keep or dismiss on the desk');
const sug = s => (s ? { status: 'suggested' } : {});

server.tool('chart_get_bars', 'Recent candles for a symbol (times in New York time). Use it to read price action before marking.',
  { symbol: Sym, timeframe: TF.default('5m'), limit: z.number().int().min(10).max(500).default(120) },
  wrap(async ({ symbol, timeframe, limit }) => {
    const r = await getBars(symbol, timeframe);
    const rows = r.bars.slice(-limit).map(b => `${fmtET(b.time)} | ${b.open.toFixed(2)} ${b.high.toFixed(2)} ${b.low.toFixed(2)} ${b.close.toFixed(2)} | ${b.volume}`);
    return `${r.symbol} ${timeframe} from ${providerInfo().label}${r.stale ? ' (STALE copy: ' + r.error + ')' : ''}\ntime ET | open high low close | volume\n` + rows.join('\n');
  }));

server.tool('chart_levels', 'Calculated facts: prior day high/low/close, premarket high/low, open, opening gap, VWAP, ATR, unfilled 15m fair value gaps and daily support/resistance zones. Calculated by code, not guessed. Pass on any "warnings" and "clipped" (prints left out as bad) to the trader.',
  { symbol: Sym }, wrap(({ symbol }) => levelsFor(symbol)));

server.tool('chart_auto_mark', 'Draw the calculated levels, gaps and zones on the chart (replaces earlier auto marks, keeps yours).',
  { symbol: Sym }, wrap(async ({ symbol }) => { const r = await autoMark(symbol); return `Marked ${r.added} items on ${r.levels.symbol}.`; }));

server.tool('chart_draw_level', 'Draw a horizontal price level.',
  { symbol: Sym, price: z.number(), label: z.string().max(40), kind: z.enum(['support', 'resistance', 'target', 'invalidation', 'custom']).default('custom'), note: z.string().optional(), color: Color, suggest: Suggest },
  wrap(({ symbol, suggest, ...d }) => addDrawing(symbol, { type: 'level', ...d, ...sug(suggest) })));

server.tool('chart_draw_zone', 'Draw a price zone (a shaded box from a start time to the right edge).',
  { symbol: Sym, top: z.number(), bottom: z.number(), label: z.string().max(40),
    kind: z.enum(['support', 'resistance', 'gap', 'fvg-bull', 'fvg-bear', 'custom']).default('custom'),
    from: z.union([z.string(), z.number()]).optional().describe('Start time: "YYYY-MM-DD HH:MM" New York time, ISO, or unix seconds. Default: start of the chart'),
    note: z.string().optional(), color: Color, suggest: Suggest },
  wrap(({ symbol, top, bottom, from, suggest, ...d }) => addDrawing(symbol, { type: 'zone', top: Math.max(top, bottom), bottom: Math.min(top, bottom), from: parseTime(from), ...d, ...sug(suggest) })));

server.tool('chart_add_note', 'Pin a short note to a candle.',
  { symbol: Sym, text: z.string().max(60), time: z.union([z.string(), z.number()]).optional().describe('Candle time, New York time. Default: latest candle'), position: z.enum(['above', 'below']).default('above') },
  wrap(async ({ symbol, text: t, time, position }) => {
    const sec = parseTime(time) ?? (await getBars(symbol, '5m')).bars.at(-1).time;
    return addDrawing(symbol, { type: 'note', time: sec, label: t, position });
  }));

server.tool('chart_list_drawings', 'List what is drawn on a symbol, with ids.', { symbol: Sym }, wrap(({ symbol }) => listDrawings(symbol)));
server.tool('chart_remove_drawing', 'Remove one drawing by id.', { symbol: Sym, id: z.string() }, wrap(({ symbol, id }) => ({ removed: removeDrawing(symbol, id) })));
server.tool('chart_clear', 'Clear drawings. source "ai" = yours (default), "auto" = calculated marks, "all" = everything.',
  { symbol: Sym, source: z.enum(['ai', 'auto', 'all']).default('ai') }, wrap(({ symbol, source }) => ({ removed: clearDrawings(symbol, source) })));
server.tool('chart_focus', 'Switch the open chart to a symbol and timeframe.', { symbol: Sym, timeframe: TF.default('5m') }, wrap(({ symbol, timeframe }) => setFocus(symbol, timeframe)));

server.tool('indicator_list', 'Indicators on the chart (indicators.json) and the custom indicator files available in indicators/.', {},
  wrap(async () => {
    const fs = await import('node:fs');
    const files = fs.existsSync(CUSTOM_DIR) ? fs.readdirSync(CUSTOM_DIR).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3)) : [];
    return { indicators: loadIndicators(), customFiles: files };
  }));

server.tool('indicator_set', 'Add or change an indicator (the chart updates live). Built-in types: ema, sma (length), vwap, bbands (length, mult), volume (avgLength, highlightAbove, highlightColor), profile (rows, valueArea). For anything else use indicator_write; the trader turns custom code on.',
  { id: z.string().regex(/^[a-zA-Z0-9_-]+$/).describe('e.g. ema50'), type: z.enum(['ema', 'sma', 'vwap', 'bbands', 'volume', 'profile', 'custom']).optional(),
    rows: z.number().int().min(8).max(80).optional(), valueArea: z.number().min(0.5).max(0.95).optional(),
    length: z.number().int().min(1).max(500).optional(), mult: z.number().optional(), color: z.string().optional(), width: z.number().int().min(1).max(4).optional(),
    enabled: z.boolean().optional(), pane: z.enum(['price', 'lower']).optional(), label: z.string().optional(), file: z.string().optional(), params: z.record(z.any()).optional(),
    avgLength: z.number().int().optional(), highlightAbove: z.boolean().optional(), highlightColor: z.string().optional() },
  wrap(({ id, ...patch }) => updateIndicators(list => {
    const i = list.findIndex(x => x.id === id);
    if (i < 0 && !patch.type) throw new Error('New indicator needs a type');
    const next = i < 0 ? { id, enabled: true, ...patch } : { ...list[i], ...patch };
    // Custom indicator code runs inside the desk server, so only the trader switches new or changed code on.
    const prev = list[i], file = x => x && (x.file || x.id);
    if (next.type === 'custom' && next.enabled !== false && !(prev?.type === 'custom' && prev.enabled !== false && file(prev) === file(next)))
      throw new Error(`Custom indicator code runs on this computer, so the trader turns it on in the Indicators sheet after reading indicators/${file(next)}.js.`);
    if (i < 0) list.push(next); else list[i] = next;
    return next;
  })));

server.tool('indicator_remove', 'Remove an indicator from the chart (use indicator_set enabled:false to just hide it).', { id: z.string() },
  wrap(({ id }) => updateIndicators(list => { const n = list.length; list.splice(0, n, ...list.filter(x => x.id !== id)); return { removed: n - list.length }; })));

server.tool('data_sources', 'Data sources available (built-in, CSV imports and plug-ins in providers/), which one is active, and which need setup.', {},
  wrap(async () => ({ active: providerInfo(), sources: await listProviders() })));

server.tool('scan_watchlist', 'Scanner: daily numbers for every symbol on the scan list (close, 9/21/50 EMA, crosses, volume vs average, ATR, stretch from the 21 EMA, gap, yesterday\'s high/low). Apply the trader\'s rules to rank them.',
  { symbols: z.array(z.string()).optional().describe('Default: scanList in config.json') }, wrap(({ symbols }) => scanList(symbols)));

server.tool('journal_get', 'Read the trade journal as CSV. "mine" = the trader\'s journal (data/journal.csv), "sample" = the fictional practice week.',
  { which: z.enum(['mine', 'sample']).default('mine') }, wrap(({ which }) => readJournal(which)));

server.tool('journal_add', 'Add one trade to the journal.',
  { date: z.string(), symbol: z.string(), side: z.enum(['long', 'short']), entry: z.number(), exit: z.number().optional(), shares: z.number().optional(), stop: z.number().optional(),
    result_r: z.number().optional(), setup: z.string().optional(), rule_followed: z.enum(['yes', 'no']).optional(), emotion: z.string().optional(), notes: z.string().optional() },
  wrap(t => 'Added: ' + addTrade(t)));

server.tool('risk_size', 'Position size from the risk rule, calculated by code. Defaults come from config.json (account size, risk %). Never more shares than the account can buy, and it warns when a position is a large part of the account; the result says which side it assumed.',
  { entry: z.number().positive(), stop: z.number().positive(), side: z.enum(['long', 'short']).optional().describe('long needs the stop below entry, short above; inferred from the stop when left out'), account: z.number().positive().optional(), riskPct: z.number().min(0.05).max(5).optional() },
  wrap(({ entry, stop, side, account, riskPct }) => { const c = riskConfig(); return sizePosition({ entry, stop, side, account: account ?? c.account.size, riskPct: riskPct ?? c.account.riskPct, maxPositionPct: c.maxPositionPct }); }));

const Which = z.enum(['mine', 'sample', 'quarter']).default('mine').describe('"mine" = the trader\'s journal, "sample" = the fictional practice week, "quarter" = a fictional 197-trade practice quarter');
const AsOf = z.string().optional().describe('A New York date like 2026-01-05. Default: today');

server.tool('option_greeks', 'Greeks and implied volatility for ONE bought or sold call or put, calculated by code (Black-Scholes) from numbers you give: spot, strike, days to expiry (or expiry and asOf), and the option price or a volatility. Also gives the break-even at expiry and, for a bought option, how many contracts fit the trader risk budget if the whole premium were lost. Get the spot and price from the trader or a real data source: demo or delayed prices give wrong answers. It describes the option; it is not a recommendation.',
  { type: z.enum(['call', 'put']), spot: z.number().positive(), strike: z.number().positive(), days: z.number().positive().optional().describe('Calendar days to expiry'), expiry: z.string().optional().describe('Expiry date like 2026-08-28'), price: z.number().positive().optional().describe('The option price per share, as quoted'), vol: z.number().positive().max(5).optional().describe('Volatility as a decimal, 0.30 for 30 percent'), rate: z.number().min(0).max(0.25).default(0.04), divYield: z.number().min(0).max(0.25).default(0) },
  wrap(a => optionGreeks({ ...a, asOf: todayET() })));

server.tool('journal_stats', 'Journal numbers calculated by code: trades, total R, win rate, average win and loss, expectancy (average R per trade), profit factor, rule breaks and the R lost on them, and how many rows could not be read.',
  { which: Which }, wrap(({ which }) => journalStats(journalRows(which), which)));

server.tool('circuit_breaker', 'Is new risk allowed today? Checks the trader\'s journal against their limits (trades per day, daily, weekly and monthly loss in R, losing-streak cooldown). Returns TRADING_ALLOWED, COOLDOWN or HALTED with the reasons. Advice for their discipline only. Limits are in config.json under "risk".',
  { which: Which, asOf: AsOf }, wrap(({ which, asOf }) => circuitBreaker({ which, asOf: asOf || todayET() })));

server.tool('risk_today', 'How much risk today, by the trader\'s own rules: a posture (normal, reduced or none) and the risk % per trade, from the circuit breaker, recent rule breaks, free market breadth data and high-impact news today. Report it as "your rules say", never as a forecast.',
  { which: Which, asOf: AsOf }, wrap(({ which, asOf }) => riskToday({ which, asOf: asOf || todayET() })));

server.tool('market_breadth', 'Free market breadth facts for the S&P 500: % of stocks above their 200-day and 50-day averages and whether the 8-day average of that is rising or falling. Data from TraderMonty. Facts only, not a forecast; say where the data came from and how old it is.',
  {}, wrap(() => getBreadth({ today: todayET(), weakBelowPct: riskConfig().breadthWeakBelowPct })));

server.tool('pretrade_gate', 'Run the pre-trade check before the trader places a trade by hand. Computes the daily stop, trades left, cooldown, news window, same-day re-entry after a loss, size against the risk rule and position size from the journal and calendar; only entryMatchesRules and stopAtChartLevel are the trader\'s own answers. Returns GO, REVIEW_REQUIRED or NO_GO. Ask the trader those two questions; never answer them for them. Size first with risk_size or futures_size and pass the shares or contracts. It cannot place or stop an order.',
  { symbol: z.string(), side: z.enum(['long', 'short']).optional(), entry: z.number(), stop: z.number(), shares: z.number().optional(), contracts: z.number().optional(), futuresSymbol: z.string().optional().describe('e.g. MES, with contracts'),
    entryMatchesRules: z.boolean().optional().describe('The TRADER\'s answer: does the setup match an entry rule in my-rules.md?'), stopAtChartLevel: z.boolean().optional().describe('The TRADER\'s answer: is the stop at a level on the chart?'),
    which: Which, asOf: AsOf.describe('Only for practice with which=sample. Leave empty for real trades'), log: z.boolean().default(true).describe('Record the decision in data/gate-log.jsonl') },
  wrap(({ which, log, asOf, ...input }) => runGate(input, { which, log, asOf })));

server.tool('futures_size', 'Contracts for a futures trade from the stop, using each contract\'s multiplier and tick size (ES, NQ, YM, RTY, GC, CL, 6E, micros MES MNQ MYM M2K MGC MCL and more). Rounds down, never up; if one contract risks more than the budget it returns 0 and suggests the micro. ' + MICRO_NOTE,
  { symbol: z.string().describe('ES, MES, NQ, GC, 6E, /ESZ6 ...'), entry: z.number(), stop: z.number(), account: z.number().optional(), riskPct: z.number().min(0.05).max(5).optional() },
  wrap(({ symbol, entry, stop, account, riskPct }) => { const c = riskConfig(); return sizeFutures({ symbol, entry, stop, account: account ?? c.account.size, riskPct: riskPct ?? c.account.riskPct }); }));

server.tool('futures_specs', 'Futures contracts the sizer knows: dollars per point, tick size, tick value, and the micro for each. ' + MICRO_NOTE, {}, wrap(() => listSpecs()));

server.tool('journal_import', 'Import trades from a broker statement into the journal. Supports a thinkorswim Account Statement CSV (shares, futures and single options; spreads and strategies are counted and skipped, and so is any futures contract not in the sizer table) or a generic fills CSV (date,time,symbol,side,quantity,price). The trader puts the file in data/statements; pass only its name, or "@sample" for the bundled practice statement; with no file it lists what is there. ALWAYS preview first (commit false) and show the trader: the trades found, the warnings, the time zone read, and what 1R is in dollars. The export has no stop, so every R is an assumption: ASK the trader what they risk per trade in dollars and pass it as riskDollars. Never choose it for them. Only commit after they say yes. Trades that start with a sale are held back as possible sales of old holdings, and trades on a day and symbol already in the journal are held back; add them only if the trader says so. The journal is backed up before any write.',
  { file: z.string().optional().describe('File name in data/statements, or "@sample"'), format: z.enum(['auto', 'thinkorswim', 'generic']).default('auto'), timezone: z.string().default('America/New_York').describe('Time zone of the fill times in the file, for example America/Chicago. Default New York'),
    riskDollars: z.number().optional().describe('What 1R is in dollars. The TRADER must give this. Required to commit'), commit: z.boolean().default(false).describe('false = preview only'),
    includeUnsure: z.boolean().default(false).describe('Add trades that start with a sale (possible old holdings) because the trader said they really were shorts'), includeOverlaps: z.boolean().default(false).describe('Add trades on days and symbols already in the journal because the trader said so'),
    includeExpired: z.boolean().default(false).describe('Add option positions that passed their expiry with no closing trade, with an assumed exit of $0, because the trader said they expired worthless. Never for assigned, exercised or cash-settled in-the-money options') },
  wrap(({ file, format, timezone, riskDollars, commit, includeUnsure, includeOverlaps, includeExpired }) => {
    if (!file) return { files: listStatementFiles(), folder: 'data/statements', timeZones: TIME_ZONES, note: 'Put the exported CSV in data/statements, then call again with its name.' };
    const args = { text: readStatementFile(file), format, tz: timezone, riskDollars, includeUnsure, includeOverlaps, includeExpired };
    if (commit) return commitImport(args);
    const p = previewImport(args);
    return { ...p, items: p.items.map(i => ({ date: i.row.date, symbol: i.row.symbol, side: i.row.side, shares: i.row.shares, entry: i.row.entry, exit: i.row.exit, resultR: i.row.result_r, netDollars: i.netDollars, flags: i.flags, willAdd: i.willAdd })) };
  }));

server.tool('schwab_import', 'Import the trader\'s own trade history straight from Schwab (read-only: Alphaline can read accounts and trades and can never place an order). Shares, futures and single options; spreads and strategies are counted and skipped, and so is any futures contract not in the sizer table. With no dates it lists the linked accounts (last four digits only). ALWAYS preview first (commit false) and show the trades, the warnings and what 1R is. Schwab gives no stop, so ASK the trader what they risk per trade in dollars and pass it as riskDollars; never choose it. Only commit after they say yes. Schwab says whether each fill opens or closes a position, so a sale of shares held before the start date is reported and left out, not turned into a short; start earlier to include it. Duplicates and days already in the journal are held back. account "@sample" uses a bundled practice history and needs no Schwab login. Needs the trader\'s Schwab Trader API app and "npm run schwab-trader-login".',
  { account: z.string().optional().describe('Account number from the list (1, 2...), the last four digits, or "@sample"'), start: z.string().optional().describe('First day, YYYY-MM-DD (New York)'), end: z.string().optional().describe('Last day, YYYY-MM-DD'),
    riskDollars: z.number().optional().describe('What 1R is in dollars. The TRADER must give this. Required to commit'), commit: z.boolean().default(false).describe('false = preview only'),
    includeUnsure: z.boolean().default(false), includeOverlaps: z.boolean().default(false).describe('Add trades on days and symbols already in the journal because the trader said so'),
    includeExpired: z.boolean().default(false).describe('Add option positions that passed their expiry with no closing trade, with an assumed exit of $0, because the trader said they expired worthless. Never for assigned, exercised or cash-settled in-the-money options') },
  wrap(async ({ account, start, end, riskDollars, commit, includeUnsure, includeOverlaps, includeExpired }) => {
    if (account !== '@sample' && (!start || !end)) return { accounts: await schwabAccounts(), note: 'Pick an account and give a start and end date (YYYY-MM-DD).' };
    const args = { parsed: await schwabParsed({ account, start, end }), riskDollars, includeUnsure, includeOverlaps, includeExpired };
    if (commit) return commitImport(args);
    const p = previewImport(args);
    return { ...p, items: p.items.map(i => ({ date: i.row.date, symbol: i.row.symbol, side: i.row.side, shares: i.row.shares, entry: i.row.entry, exit: i.row.exit, resultR: i.row.result_r, netDollars: i.netDollars, flags: i.flags, willAdd: i.willAdd })) };
  }));

server.tool('leak_finder', 'Finds the repeating patterns that cost the trader the most: groups of 20+ trades that share one thing known at entry (trade number of the day, losses just before, how the day stood, size, symbol, setup, how they felt) and lose money against the rest, worst first, no trade counted twice, each with a confidence (clear gap / probably real / could be noise). Also what is working and anything newly losing in the last 30 days. Needs about 40 trades; below that it says so. Calculated by code from the journal. Describe it in plain words; never present a "could be noise" group as a finding, and never predict.',
  { which: Which }, wrap(({ which }) => leakFinder({ which })));

server.tool('weekly_digest', 'The weekly digest: trades, R, win rate, expectancy, profit factor, and where the mistakes were (rule breaks, overtrading, re-entering after a loss, no stop, oversize, no setup) with the R they cost, plus results by setup and by emotion. Calculated by code; you explain it and suggest ONE change, using only these numbers.',
  { which: Which, asOf: AsOf.describe('Any date in the week to review (default: today)') }, wrap(({ which, asOf }) => weeklyDigest({ which, asOf: asOf || todayET() })));

server.tool('alert_set', 'Set a price alert. The chart page plays a sound and shows a notification when price crosses it.',
  { symbol: Sym, price: z.number(), direction: z.enum(['above', 'below']), note: z.string().max(80).optional() }, wrap(a => addAlert(a)));
server.tool('alert_list', 'List price alerts, including ones already triggered.', {}, wrap(() => listAlerts()));
server.tool('alert_remove', 'Remove a price alert by id.', { id: z.string() }, wrap(({ id }) => ({ removed: removeAlert(id) })));

server.tool('rules_save', 'Save the trader\'s rules to my-rules.md (replaces the file; a backup is kept). Only after the trader has approved the wording.',
  { markdown: z.string().min(20) }, wrap(async ({ markdown }) => {
    const fs = await import('node:fs'); const path = await import('node:path'); const { ROOT } = await import('./lib/config.js');
    const f = path.join(ROOT, 'my-rules.md'); if (fs.existsSync(f)) fs.copyFileSync(f, f + '.bak');
    fs.writeFileSync(f, markdown); return 'Saved my-rules.md (previous version in my-rules.md.bak).';
  }));

server.tool('indicator_write', 'Save a custom indicator file (indicators/<name>.js). It is saved OFF: the code runs on the trader\'s computer with no sandbox, so the trader reads it and turns it on in the Indicators sheet. Code must follow indicators/rsi.js: export default { label, pane, compute(bars) } returning [{ time, value }]. Plain arithmetic on candles only: no imports, network or file access.',
  { name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/), code: z.string().min(20).max(20000), pane: z.enum(['price', 'lower']).default('lower'), color: z.string().optional() },
  wrap(async ({ name, code, pane, color }) => {
    // A basic check only, not a sandbox: the trader reading the file before turning it on is the real protection.
    if (/\b(import|require|process|fetch|child_process|fs|eval|Function|globalThis|constructor)\b/.test(code.replace(/export default/g, ''))) throw new Error('Indicators may only do arithmetic on the candles: no import, require, process, fetch, eval, Function, globalThis, constructor or file access.');
    const fs = await import('node:fs'); const path = await import('node:path');
    // Switch the entry off before the new code lands, so an indicator that was already on never runs unread code.
    updateIndicators(list => {
      const item = { id: name, type: 'custom', file: name, pane, color: color || '#a78bfa', width: 1, enabled: false };
      const i = list.findIndex(x => x.id === name); if (i < 0) list.push(item); else list[i] = { ...list[i], ...item };
      for (const x of list) if (x.type === 'custom' && x.file === name) x.enabled = false;
    });
    fs.mkdirSync(CUSTOM_DIR, { recursive: true }); fs.writeFileSync(path.join(CUSTOM_DIR, name + '.js'), code);
    return 'Saved indicators/' + name + '.js. It is off until the trader reads the file and turns it on in the Indicators sheet (the code runs on their computer).';
  }));

server.tool('scanlist_set', 'Replace the scanner\'s symbol list (config.json scanList).', { symbols: z.array(z.string()).min(1).max(60) },
  wrap(async ({ symbols }) => {
    const { updateConfig } = await import('./lib/config.js');
    const cfg = updateConfig(c => { c.scanList = symbols.map(s => s.toUpperCase()); });
    return 'Scan list is now: ' + cfg.scanList.join(', ');
  }));

server.tool('news_get', 'Recent market headlines and this week\'s US economic calendar (high/medium impact).',
  { symbols: z.array(z.string()).optional().describe('Also pull headlines for these tickers. Default: the watchlist') },
  wrap(({ symbols }) => getNews(symbols || loadConfig().watchlist)));

server.tool('brief_get', 'Read today\'s brief (or the latest one).', {}, wrap(() => readBrief() || 'No brief yet. Run: npm run brief'));
server.tool('brief_save', 'Save today\'s morning brief (Markdown). It shows in the desk sidebar.',
  { markdown: z.string().min(20) }, wrap(({ markdown }) => 'Saved to ' + saveBrief(markdown)));
server.tool('rules_get', 'Read the trader\'s own rules (my-rules.md). Always read these before marking a chart or writing a brief.',
  {}, wrap(() => readRules() || 'my-rules.md is empty.'));

await server.connect(new StdioServerTransport());
