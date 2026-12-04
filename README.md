# Alphaline

**Free trading charts that run on your own computer, and that your own AI draws on.**

Bring the Claude or Codex subscription you already have. Ask it to "mark today's key levels using my rules" and watch the lines appear. No account, no drawing limits, no monthly fee. Your charts, drawings and notes stay in one folder on your machine.

Made by [Alpha Trading Pros](https://alphatradingpros.com). For learning only, not financial advice. Trading involves risk.

**[Get started](#quick-start-no-terminal)** · **[Join the community](https://github.com/umair-tareen/alphaline/discussions)** · Free and open source (MIT)

![Your AI marking levels, gaps and zones on SPY in Alphaline](docs/images/alphaline-demo.gif)

| Dark | Light |
|---|---|
| ![Alphaline in dark mode with the 9 and 21 EMA, volume profile and plain-English levels](docs/images/alphaline-dark.png) | ![Alphaline in light mode with each mark explained](docs/images/alphaline-light.png) |

![Every mark your AI draws, listed and explained](docs/images/alphaline-marks.png)

*Screenshots use delayed demo prices.*

## What you get out of the box
- Clean candlestick charts in 5 minute, 15 minute, 1 hour and 1 day candles, light and dark
- The 9 and 21 EMA, plus volume bars that turn white when trading is busier than usual
- **Mark key levels** in one click: yesterday's high, low and close, the pre-market high and low, the opening gap, nearby support and resistance areas, and fast-move gaps (fair value gaps)
- Every mark has a plain-English name and a one-line explanation, written for people new to trading
- A **Today** panel that describes the day in plain sentences (facts, never forecasts) and a morning brief with the day's scheduled US economic news
- Volume profile, VWAP, Bollinger Bands, SMA and RSI one switch away
- **Risk tools that keep you honest** (all calculated by code, none can touch an order):
  - **Journal stats and a weekly digest**: win rate, average per trade, profit factor, and where your mistakes were made and what each cost you in R
  - **Import from thinkorswim**: choose your Account Statement CSV in the Journal tab, check the preview, confirm what 1R is for you, and your trades are added. Shares, futures (dollars per point from the futures table), and single options. Fills are joined into whole trades (scale-ins, partial exits, shorts, reversals). Spreads and strategies are counted and skipped, never imported leg by leg. A fictional sample statement is in `kit/`
  - **Import from Schwab**: read your own trade history straight from your Schwab account (read-only: Alphaline cannot place orders), preview it, confirm 1R, add. Needs a Schwab Trader API app; a practice account in the import box works with no login
  - **Leak finder**: after about 40 trades, it finds the repeating pattern that costs you most (say, your 4th trade of the day) and tells you how sure it is. A fictional practice quarter is included to try it on
  - **Circuit breaker and "risk today"**: trades per day, daily, weekly and monthly loss limits and a losing-streak cooldown, from your own journal. Set the limits in `config.json`
  - **Pre-trade gate**: GO, REVIEW or NO_GO before you place a trade, checked against your journal, the news calendar and your risk rule
  - **Futures position sizer**: contracts from your stop for ES, NQ, GC, 6E and more, with micros. It rounds down and suggests the micro when one contract is too big
  - **Market breadth**: free daily S&P 500 breadth facts, credited to TraderMonty
- **Read-only by design.** There is no way for the app or the AI to place a trade

## Your AI, your chart
Open Claude Code or Codex in this folder and talk to it:
- "Mark today's key levels on SPY using my rules"
- "Explain this chart to me like I'm new to trading"
- "Suggest support and resistance for QQQ and let me choose" (suggestions show dotted with a Keep button)
- "Add the 50 SMA" or "Make me an indicator that shows when price is far from VWAP"
- "Write my morning brief"

It reads **my-rules.md** first: your strategy in plain words. Change that file and your AI marks the chart your way.

## Plug in your own data
| Source | Cost | Setup |
|---|---|---|
| Demo | Free | None. Delayed prices, for learning |
| CSV files | Free | Drop an export from thinkorswim, Webull, TradingView, NinjaTrader or any broker into `data/import` |
| Alpaca | Free account | Paste your keys into `config.local.json` |
| Schwab / thinkorswim | Free for Schwab clients | Developer app, then `npm run schwab-login` |
| Anything else | | Copy `providers/_template.js`, or ask your AI to write it. It appears in the app under **Data** |

Webull users can also run Webull's official read-only connector next to Alphaline. See [SETUP.md](SETUP.md).

## Make your own indicators
Built-ins are switched on and off in the app or in `indicators.json`. For anything else, drop a file in `indicators/` (see `indicators/rsi.js`), or ask your AI to write it. Ideas for what to build next, including order-flow views like footprint charts and depth heatmaps, are in [docs/indicator-ideas.md](docs/indicator-ideas.md).

## Quick start (no terminal)
1. Install [Node.js](https://nodejs.org) (the LTS version) and the [Claude desktop app](https://claude.ai/download).
2. Download this repo: the green **Code** button, then **Download ZIP**. Unzip it somewhere you'll find it, like Documents.
3. Double-click **Start Alphaline** (Mac: **Start Alphaline.command**). The first run sets itself up, then your chart opens in the browser.
4. Double-click **Connect Claude**. Quit Claude completely, open it again, and ask: "Mark today's key levels on SPY using my rules."

The `kit` folder has the prompts, the risk checklist, a journal template and a fictional practice week.

## Quick start (terminal)
You need [Node.js](https://nodejs.org) 18 or newer.
```
git clone https://github.com/umair-tareen/alphaline
cd alphaline
npm install
npm start
```
Open http://localhost:4321. Press **Mark key levels**. Then open `claude` or `codex` in the same folder.

## Why we built it
Free TradingView users began reporting a cap of about 30 chart drawings in November 2026. TradingView hasn't confirmed it; [docs/why-alphaline.md](docs/why-alphaline.md) keeps what's confirmed apart from what's reported. Alphaline has no drawing limit, keeps your data on your computer, and is free.

## Learn with us
We want Alphaline to be a place to learn, not just a download. In [Discussions](https://github.com/umair-tareen/alphaline/discussions) you can:
- Ask for help getting set up
- Share your chart and the rules you wrote in `my-rules.md`
- Share an indicator or data plug-in you made
- Say what you want built next

Please don't post trade calls or API keys.

**Want to build it live?** The [Alpha Trading Pros intensive](https://alphatradingpros.com/cohort/) is on Saturday, December 12, 2026: we set up your desk and write your rules file together. It is paid; Alphaline stays free either way.

## Files
| Path | What it is |
|---|---|
| `my-rules.md` | Your strategy, in plain words. Your AI follows it |
| `indicators.json`, `indicators/` | Which indicators show, and your own indicator files |
| `providers/` | Your own data sources (plug-ins) |
| `config.json` | Data source, watchlist, news sources |
| `config.local.json` | Your API keys. Git ignores it |
| `data/` | Prices, drawings, briefs, imports. Delete it any time to start fresh |

## Licence
MIT for Alphaline's code. The risk tools are adapted from [claude-trading-skills](https://github.com/tradermonty/claude-trading-skills) by TraderMonty (MIT). Charts are drawn with [KLineChart](https://github.com/klinecharts/KLineChart) (Apache 2.0). See NOTICE.
