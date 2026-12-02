# Setup

## 1. Data
| Provider | Cost | Setup |
|---|---|---|
| `demo` | Free | None. Delayed data from Yahoo's public chart endpoint, which is unofficial: good for learning, can change without notice. |
| `csv` | Free | Put exported files in `data/import/`, named `SYMBOL.csv` or `SYMBOL_5m.csv` (also `_1m`, `_15m`, `_1h`, `_1d`). Columns are found by name: time or date (+ time), open, high, low, close, volume. Smaller candles are rolled up into larger ones automatically. |
| `alpaca` | Free account | Sign up at alpaca.markets, create API keys (paper account is fine), add them to config.local.json. Uses the free IEX feed. |
| `schwab` | Free for Schwab clients | thinkorswim accounts. Register an app at developer.schwab.com (choose Market Data Production; callback URL `https://127.0.0.1`). Approval can take several days, so apply early. Add the app key and secret to config.local.json, then run `npm run schwab-login`. Schwab asks you to log in again every 7 days. |
| your own | | Copy `providers/_template.js` to `providers/<name>.js` and fill in `getBars`. It shows up in the app's **Data** sheet. |

You can switch sources in the app (**Data**) or with `"provider"` in config.json.

**Pre-market from 4:00 AM:** Schwab's extended-hours data starts at 7:00, and the highs and lows between 4:00 and 7:00 are often the levels that matter. If Alpaca keys are set (free account; in config.local.json or the `APCA_API_KEY_ID` / `APCA_API_SECRET_KEY` environment variables), the pre-market high and low use Alpaca's full consolidated tape from 4:00 whatever the chart source is. Alpaca serves that tape free once it is 15 minutes old.

Copy `config.local.example.json` to `config.local.json` and fill in only the provider you use.

**Webull:** Webull publishes its own official MCP server (`webull-openapi-mcp`, run with `uvx webull-openapi-mcp serve`). Add it next to the desk so your AI can read Webull quotes and your account, and set `WEBULL_TOOLSETS=account,market-data` to keep it read-only. It needs a Webull OpenAPI key and an OpenAPI market data subscription. A Webull chart feed for the desk itself is planned.

## 2. Your AI
**Claude Code:** run `claude` in this folder. `.mcp.json` registers the `alphaline` tools; approve them when asked.

**Codex:** add to `~/.codex/config.toml` (use your real path):
```toml
[mcp_servers.alphaline]
command = "node"
args = ["C:/path/to/alphaline/mcp.js"]
```

**Claude Desktop:** Settings > Developer > Edit Config, then add (use your real path):
```json
{ "mcpServers": { "alphaline": { "command": "node", "args": ["C:/path/to/alphaline/mcp.js"] } } }
```

**An AI without MCP** (Pi, a local model, a script): call the same tools from a shell with `node scripts/tool.js <tool> '<json>'`, for example `node scripts/tool.js chart_levels '{"symbol":"SPY"}'`. `node scripts/tool.js list` shows them all.

Check it works: `npm test` calls every tool once; `npm run test:unit` checks the calculations.

## 3. Morning brief on a schedule
`npm run brief` writes the facts (calendar, levels, headlines). `scripts/morning.ps1` (Windows) or `scripts/morning.sh` (Mac/Linux) runs that, then asks Claude Code or Codex to write your brief with your rules.

- Windows: in PowerShell in this folder, run `scripts/schedule-windows.ps1` once. It runs weekdays at 8:30 AM by this PC's clock.
- Mac/Linux: `crontab -e` and add `30 8 * * 1-5 /path/to/alphaline/scripts/morning.sh` (adjust for your time zone).

News sources and the calendar are in config.json under `news`. Change or remove any of them.

## 4. Your data
Everything lives in `data/`: `bars/` (price cache), `drawings/` (one file per symbol), `briefs/`, `news/`, `secrets/` (Schwab login). Back it up by copying the folder; wipe it by deleting it.

## Import your trades from thinkorswim
1. In thinkorswim: **Monitor**, then **Account Statement**. Pick the date range, then use the export button at the top right of the statement (the exact label can differ between versions) and save the CSV.
2. In Alphaline, open **Journal**, then **Import from thinkorswim**, and choose the file. Or put the file in `data/statements` and ask your AI to import it.
3. Check the preview. Set **1R in dollars** to what you actually risk on a trade: the export has no stop, so every result in R is worked out from this number.
4. Tick the confirmation and add the trades. Your old journal is copied to `data/journal.backup-...csv` first, and importing the same file again adds nothing.

Things to know:
- **Options.** Single options only. A spread or strategy (vertical, condor, butterfly, calendar, roll and so on) is counted and named in the preview but skipped, so a multi-leg order never becomes several trades. The journal symbol is the contract (for example `NVDA 28AUG26 180C`), so it never clashes with NVDA shares, and the shares column holds contracts at the size printed on the line (normally x100).
- **Options that expire.** An expiring option has no closing trade, so the statement cannot say how it ended. If its expiry date is before the end of your statement, it is shown as **expired** and held back. Tick the box to add it with an exit of $0 (a bought option loses the whole premium, a sold one keeps it). Do not tick it for an option that was assigned, exercised, or cash-settled in the money: the real result is not $0, so enter those by hand. If the statement's end date cannot be read, nothing is treated as expired.
- **Selling to open.** thinkorswim's Cash Balance has no open/close flag, but the **Account Trade History** section of the same export does (Pos Effect: TO OPEN or TO CLOSE). Keep that section in the file you use: Alphaline matches each row to its fill by date, second, symbol, side, quantity and price, and a sale marked TO OPEN is then a confirmed short (or a sold option) instead of being held back. A fill with no matching row is judged as before, and the preview says how many matched. Without the section, any trade that starts with a sale is held back until you confirm. Schwab marks opening and closing itself.
- **Shares and futures.** Futures are read from the statement's **Futures Statements** section; each contract's dollars per point comes from Alphaline's table (ES $50, MES $5, NQ $20 and so on), and a contract that is not in the table is skipped by name instead of guessed. A futures trade is dated by its exchange session, so an evening fill counts toward the next day, and the journal's shares column holds contracts. The micro-contract figures are unverified: check one trade against your statement.
- **Start before you bought.** The export does not say whether a sale closes shares you already held or opens a short. Trades that open with a sale are held back until you say they really were shorts, so export from before you bought if you can.
- **Time zone.** thinkorswim stamps fills with your computer's clock. If you are not in New York, pick your zone in the import box so late-day fills land on the right day.
- **Left blank on purpose:** stop, setup, how you felt and whether you followed your rules. Fill them in the journal if you want them counted. Imported trades are never flagged as mistakes for those blanks.
- **Other brokers:** any CSV with the columns `date,time,symbol,side,quantity,price` (optional `fees`) works.

## Import your trades straight from Schwab (read-only)
This needs a second Schwab developer app from the one used for prices. It is not required: the statement file import above works without it.
1. At developer.schwab.com create an app with the **Accounts and Trading Production** API (the trade-history one) and wait for Schwab to approve it. Keep the callback URL as `https://127.0.0.1`.
2. Add its key and secret to `config.local.json`, next to the market-data block:
   `"schwabTrader": { "appKey": "...", "appSecret": "...", "redirectUri": "https://127.0.0.1" }`
   (If one app has both APIs you can skip this and it reuses the `schwab` block.)
3. Run `npm run schwab-trader-login`, open the link, approve, and paste back the address the browser lands on. Schwab asks again every 7 days.
4. Journal tab, **Import trades**, **Schwab account**: pick the account, type the dates, preview, confirm 1R, add. To try it with no login, pick the practice account.

Alphaline only ever asks Schwab for your account list and your trades. The Trader API can place orders, so a test checks that no order request exists anywhere in the code. The tool shows only the last four digits of your accounts.
Fills from Schwab say whether they open or close a position. A sale of shares you bought before your start date is reported and left out instead of being treated as a short: start the date range earlier to include it. The endpoint layout follows open-source clients and has not been checked against your account, so the preview shows what was read before anything is written.
