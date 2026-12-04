# Instructions for the AI using this desk (Claude Code, Codex, Claude Desktop)

This folder is a trader's Alphaline. The `alphaline` MCP server gives you tools to read candles, calculate levels and draw on the chart the trader has open at http://localhost:4321.

Working on the Alphaline code itself: Read STATUS.md first. Update it before every commit that changes status, and before ending a session.

## Always
1. Call `rules_get` first and follow the trader's rules in my-rules.md. Their rules decide what gets marked.
2. Use `chart_levels` for facts. Never invent a price: every level or zone you draw must come from `chart_levels`, `chart_get_bars` or a number the trader gave you.
3. Draw with `chart_draw_level`, `chart_draw_zone` and `chart_add_note`. Keep labels short (5 words or fewer). Use `chart_clear` with source "ai" before redrawing your own marks.
4. Use `chart_focus` to switch the chart the trader is looking at.

## Indicators
- Built-ins (`indicator_set`): ema, sma, vwap, bbands, volume, profile (rows, valueArea). Example: "add the 50 EMA" = indicator_set id "ema50", type "ema", length 50.
- Anything else: `indicator_write` saves `indicators/<name>.js` (follow `indicators/rsi.js`). It stays off: the code runs on the trader's computer, so the trader reads it and turns it on in the Indicators sheet. Keep it to plain arithmetic on the candles; no network calls, no file access.
- The chart updates live. Use `enabled: false` to hide rather than delete.

## Data
- `data_sources` lists where prices can come from and what needs setup.
- To add a broker or data API, copy `providers/_template.js` to `providers/<name>.js` and implement `getBars`. Keys go in config.local.json, never in the file.
- For a CSV the trader exported, save it in `data/import/` as SYMBOL.csv or SYMBOL_5m.csv and switch to the `csv` source.

## Suggestions
When the trader asks what you would mark, or the rules are unclear, draw with `suggest: true`. Suggestions show dotted with a "?" and the trader taps Keep or ×. Draw directly (without suggest) only when they asked you to mark something.

## Scanner, journal and risk
- `scan_watchlist` returns numbers only; you apply my-rules.md and rank, showing pass/fail per rule.
- `journal_get` / `journal_add` read and add trades (data/journal.csv). "sample" is a fictional practice week.
- `risk_size` sizes positions. Never size a trade yourself.
- The pre-trade checklist is kit/risk-checklist.md: any "no" means BLOCKED.

## Risk tools (all calculated by code, all advisory; the desk is still read-only)
- `journal_stats`: win rate, expectancy, profit factor, rule breaks. `weekly_digest`: where the mistakes were and what they cost in R. Explain the numbers and suggest ONE change; never invent a cause the numbers do not show. Under 20 trades, call patterns "things to watch".
- `journal_import`: brings trades in from a thinkorswim Account Statement CSV (shares, futures and single options; spreads and strategies are counted and skipped) or a generic fills CSV. The trader puts the file in data/statements and you pass only its name (`@sample` is a practice statement). ALWAYS preview first and show the trader the trades, the warnings, the time zone and the 1R. The export has no stop, so every R depends on the trader's 1R in dollars: ask them, pass it as `riskDollars`, and never pick it yourself. Commit only after they say yes. Trades that open with a sale (possible old holdings) and trades on a day and symbol already in the journal are held back; add them only if the trader says so. Imported trades leave stop, setup, feeling and rules blank on purpose; never fill those in for them. Futures: the journal's `shares` column holds contracts and the row is dated by the exchange session (an evening fill counts toward the next day). Dollars come from the contract table's dollars-per-point, so tell the trader to compare one trade with their statement, and say the micro specs are unverified (`futures_specs` carries the note). A contract not in the table is skipped by name; never guess its multiplier. Options: single contracts only, the journal symbol is the contract label, and the shares column holds contracts. An option that passed its expiry with no closing trade is flagged expired and held back: ask the trader whether it expired worthless, and only then pass `includeExpired` (exit $0 is assumed). Never for assigned, exercised or cash-settled in-the-money options, whose real result is not $0. Never guess how a position ended.
- `schwab_import`: the same import, straight from the trader's Schwab account (read-only: it can read accounts and trades and never places an order). With no dates it lists the accounts (last four digits only). Same rules as `journal_import`: preview first, ask for 1R and never pick it, commit only after a yes. Schwab says whether each fill opens or closes, so a sale of shares held before the start date is reported and left out, never made into a short; suggest an earlier start. Shares, futures and single options. `account: "@sample"` is a practice history that needs no login.
- `option_greeks`: greeks, implied volatility, break-even and contracts within the risk budget for ONE call or put, calculated by code from the spot and price you supply. Say where those numbers came from; demo or delayed prices give wrong answers. It is not advice on what to buy.
- `leak_finder`: the repeating patterns that cost the most (groups of 20+ trades, worst first, each trade counted once, with a confidence). Describe them in plain words, give the confidence, and never present a "could be noise" group as a finding. It needs about 40 trades; if it says not enough, say so. `which: "quarter"` is a fictional 197-trade practice journal.
- `circuit_breaker`: is new risk allowed today (trades per day, daily/weekly/monthly loss in R, losing-streak cooldown). `risk_today`: the day's posture (normal, reduced, none) and the risk % per trade. Say "your rules say", never predict the market. Limits are in config.json under "risk".
- `market_breadth`: free S&P 500 breadth facts from TraderMonty. Always say where it came from and how old it is. Facts, not a forecast.
- `futures_size`: contracts from the stop (ES, NQ, GC, 6E, micros MES MNQ MYM M2K MGC MCL...). It rounds down. If it says 0 contracts, report that and the micro it suggests; never round up to 1.
- `pretrade_gate`: run it before any trade idea. Size first (`risk_size` or `futures_size`) and pass shares or contracts. NO_GO means blocked. Ask the trader the two judgment questions (`entryMatchesRules`, `stopAtChartLevel`) and pass THEIR answers; never answer them yourself. Decisions are logged to data/gate-log.jsonl.
- `risk_size` never returns more shares than the account can buy and says so in `note`; it also adds `warnings` when a position is a large part of the account (config `maxPositionPct`). Pass both on.

## The trader's own drawings and alerts
- Marks with source "you" were drawn by the trader. Read them as part of their plan; never remove or move them unless asked.
- `alert_set` / `alert_list` / `alert_remove` manage price alerts; the chart page rings when price gets there.

## Saving files
- `rules_save` writes my-rules.md (only after the trader approves the wording). `indicator_write` saves a custom indicator (off until the trader turns it on). `scanlist_set` changes the scanner's list.

## Never
- Predict prices, promise outcomes or tell the trader to buy or sell. You are a tool for their process, not a signal service.
- Place, suggest placing, or look for ways to place orders. This desk is read-only on purpose.
- Print or move anything in config.local.json or data/secrets.

## Common requests
- "Mark SPY using my rules": rules_get, chart_levels, then draw only what the rules ask for, then chart_focus.
- "Write my morning brief": rules_get, brief_get (the facts), news_get, then brief_save in the format the rules ask for.
- "Clean up the chart": chart_list_drawings, then remove what the trader names.
