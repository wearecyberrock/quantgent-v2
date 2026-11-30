# Quantgent V2

A trading bot with a web dashboard and four modes:

| Mode | What it trades | Broker | How it trades |
|---|---|---|---|
| **Deriv** (main) | Gold multipliers | Deriv | Fully automatic, every candle, stop-loss on every trade |
| **US Market** | The S&P 500 (SPY) | Interactive Brokers (works from Jamaica) or Alpaca (US residents) | Holds it while it is above its 10-month average, cash when below |
| **US Stocks** | Apple, Microsoft, Nvidia, Amazon, Alphabet | same | Same rule, each stock on its own, equal weight |
| **Jamaica Stocks** | NCB Financial, GraceKennedy, Sagicor, JMMB, Wisynco | Your JSE broker | Same rule; tells you what to buy/sell, you place it in your broker app |

It runs on your computer or your VPS, has an MCP server so your agents can run it, and starts on demo/paper.

## Desktop app

Download from the repository's Releases (or build it yourself, below):

- **Windows:** `Quantgent-<version>-win.zip`: unzip, run `Quantgent.exe`. (An installer `.exe` is built by the
  `desktop` GitHub workflow on Windows.)
- **Mac:** `.dmg` from the `desktop` workflow (built on a Mac; unsigned, so right-click -> Open the first time).
- **Linux:** `Quantgent-<version>.AppImage`.

The app runs the trading engine inside it and opens the website in its own window, already connected. Close the
window while a bot is running and it keeps trading from the tray icon; **Quit** in the tray stops everything.
Only one copy runs at a time. Everything is set up in **Settings** (the sliders icon): keys, AI, co-pilot.

Build it yourself: `npm install`, then `npm run desktop` (run), `npm run dist:win`, `npm run dist:mac` or
`npm run dist:linux` (Windows installers need Windows or Wine; Mac builds need a Mac).

## Your money on screen

Under the price: **balance**, **today**, **total profit/loss**, **win rate**, **open positions**. Below the chart:

- **Open positions:** market, buy or sell, stake and multiplier (or shares), entry, stop, target, money at risk,
  when it closes, and whether the strategy, the AI or both opened it. Entry, stop and target are also drawn on the chart.
- **Trades:** every closed trade with entry -> exit, stake, profit/loss, result in R (multiples of the money risked)
  and its source. Stock modes list their orders (shares, price, stop, reason).

## AI: Claude, Antigravity or ChatGPT

Pick in Settings -> AI (and press **Test the AI**):

| Choice | What you need |
|---|---|
| **Claude** | an Anthropic API key |
| **Antigravity / any Assimilis model** | Assimilis running on the same computer with your Antigravity login. Quantgent finds its key by itself. Models like `@antigravity:gemini-4-argon-high`, `@antigravity:claude-opus-5-5-high`, or your ChatGPT plan through Hermes (`@openai-codex:...`), or `auto`. |
| **ChatGPT subscription** | the Codex CLI: `npm i -g @openai/codex`, then `codex login` with your ChatGPT account |

The same AI reads and draws on the chart and runs the co-pilot.

## The AI co-pilot (Deriv)

When a bot's strategy fires, the co-pilot checks whether the signal and the chart **line up**: the structure, the
zones near price, and the patterns that have a decent record on that market. Settings -> AI co-pilot:

- **Off**: strategies trade alone.
- **Advise**: it says what it thinks (shown under the bot line) and changes nothing.
- **Confirm**: a trade only goes ahead if it agrees. It may adjust the stop (0.75x-1.5x) and the target (1R-3R).
- **Autonomous**: confirm, and it may open its own trades when structure and well-recorded patterns clearly agree
  (confidence 0.65 or more).

It never sets the trade size: your risk per trade and the safety gate always do. If the AI can't be reached, the
strategy trades alone (or skips, if you choose). **Scorecard:** every signal it skips is followed on the chart to see
what it would have done, so the co-pilot line shows "trades it approved +xR · signals it skipped would have made yR".
If skipped signals would have made money, the co-pilot is hurting, and you will see it.

## The chart

Every mode opens on a TradingView chart of its market, marked up the way a trader marks a chart:

- **Zones**: green demand/support boxes under price, red supply/resistance boxes above it.
- **Lines**: trendlines, wedges, triangles and harmonic legs, and key levels.
- **Patterns**: 171 detectors ported from Quantgent V1 (harmonics, classical, candlesticks, smart-money concepts,
  support/resistance, Elliott/Wyckoff, indicator and volume patterns). They never look ahead.
- **History**: every pattern on the chart shows its own record on that market: how many times it appeared before
  and how often price then moved its way within 6 candles. Click a pattern to see each past time on the chart
  (green dot = it worked, grey = it didn't). This is the honest answer to "do patterns work?": you see it per pattern,
  per market, instead of trusting anyone's claim.
- **AI**: "Ask AI to read and draw this chart" sends Claude the raw candles, the swing points, every detected pattern
  and each one's record; Claude writes a short read and a plan and draws its own zones, trendlines, levels and notes
  (marked ✦). Every drawing is checked against the real price and time range before it is shown. Needs
  `ANTHROPIC_API_KEY` in `~/.quantgent/.env` (model: Claude Opus 5.5; a declined request is retried once on Opus 4.8).
- **Trades**: the bot's own entries and results.

On gold over the last year: 9,612 past pattern occurrences, and none passed a strict test on unseen data yet. Use the
drawings as a map for your own decisions; the bot's trading rules are separate (below).

## What to expect (read this)

- **US Market is the one with real long-run evidence.** Over 145 years of S&P 500 data, the bot's rule made about
  **10.8% a year with a worst fall of 43%**, against 9.4% a year and an 82% fall for just holding. Since 1950:
  12.2% a year, worst fall 19%. It trails plain holding in long bull markets (2010-2026: 12.8% vs 14.4%).
  Check it in the dashboard (US Market -> "Show the history test") or `quantgent backtest us_market`.
- **Deriv has no proven edge.** Tested on 18 Deriv markets with Deriv's real fees: every strategy lost money overall,
  and none beat random entries. The gold bots made money in this year's gold rally, and so did random entries.
  Run it on demo; use real money on Deriv only as money you can afford to lose.
- **Single stocks and JSE stocks** follow the same rule as the S&P 500, but individual stocks swing more and were not
  tested over the same history. JSE data needs a source (see below).
- No bot can guarantee profit. Everything shown is history, not a forecast.

## Why these markets

- **S&P 500 (SPY)**: you asked why not the popular one: this is it. It is the 500 biggest US companies in one
  fund, the most traded market in the world, and the one with the longest record. SPY is the S&P 500 fund.
- **US stocks**: the five most traded large US companies. Change the list in settings.
- **Interactive Brokers**: Alpaca, the usual bot broker, did not list Jamaica as a supported country; IBKR accepts
  Jamaican residents and has a full trading API. US residents can use Alpaca instead.
- **JSE**: no Jamaican broker (JMMB, NCB, Sagicor, Barita...) offers a trading API, so no bot can place JSE orders by
  itself. Quantgent does everything else: it watches the prices, decides, and shows you the exact order
  ("BUY 120 NCBFG"); you place it in your broker app and type in the price you got.

## Install

```bash
git clone https://github.com/wearecyberrock/quantgent-v2 && cd quantgent-v2
npm install
node bin/quantgent.js init        # makes ~/.quantgent with a .env file for your keys
node bin/quantgent.js run         # starts the dashboard and the Deriv bot (demo)
```

Open the address it prints (http://127.0.0.1:8799) and paste the **admin token** from `~/.quantgent/admin.token`.

## Connect each mode

**Deriv**: at developers.deriv.com create an App ID and a token with **Trade** scope only. In `~/.quantgent/.env`:
`DERIV_TOKEN`, `DERIV_APP_ID`, `DERIV_DEMO_ACCOUNT_ID` (VRTC...), `DERIV_REAL_ACCOUNT_ID` (CR...).

**US Market / US Stocks (Interactive Brokers)**:
1. Open an IBKR account (a paper account comes with it).
2. Download IBKR's *Client Portal Gateway*, start it (`bin/run.sh root/conf.yaml`, or `bin\run.bat` on Windows).
3. Open https://localhost:5000 and log in: your **paper** username for demo, your normal username for real money.
   IBKR asks you to log in again about once a day.
4. Historical prices through the API can need an IBKR market-data subscription.
US residents with Alpaca instead: `QUANTGENT_US_BROKER=alpaca` plus `ALPACA_KEY_ID` / `ALPACA_SECRET`.

**Jamaica Stocks**: give it prices, either a CSV per stock in `~/.quantgent/data/jse/` (`NCBFG.csv` with columns
`date,open,high,low,close`; export from your broker or the JSE site) or a Twelve Data key (`TWELVEDATA_KEY`; JSE prices
need their Grow plan). Then in the dashboard, open **Jamaica Stocks**, press Start, and check "Orders to place".

`node bin/quantgent.js doctor` checks every connection.

## Real money

In the dashboard: open a mode, press **Go live (real money)** (admin token). Or in a terminal:
```bash
node bin/quantgent.js live on deriv      # or us_market, us_stock, jse
node bin/quantgent.js live off           # back to demo/paper
```
For IBKR, the gateway must be logged into your real account; the bot refuses to trade if demo/real don't match.
Agents (MCP) cannot switch to real money.

## Settings (`~/.quantgent/config.json`)

```json
{
  "areas": {
    "us_stock": { "symbols": ["AAPL", "MSFT", "NVDA", "TSLA"] },
    "jse": { "symbols": ["NCBFG", "GK", "JBG", "SVL"] },
    "deriv": {
      "bots": [{ "symbol": "frxXAUUSD", "strategy": "london_breakout", "granularity": 3600 }],
      "risk": { "maxStakePctPerTrade": 2, "dailyLossLimitPct": 10 }
    }
  }
}
```
Deriv strategies: `london_breakout`, `donchian_trend`, `ema_cross`. `maxStakePctPerTrade` = % of the balance lost if
a Deriv trade hits its stop. Stock modes put about 95% of the account to work, split equally across the list.

## Commands

| | |
|---|---|
| `run [--areas deriv,us_market,us_stock,jse]` | dashboard + bots (Deriv starts by default) |
| `status` / `signal <mode>` | what is running / what each rule says now |
| `backtest us_market` | the 145-year S&P 500 test |
| `research` | every Deriv strategy on every Deriv market with real fees, vs random |
| `live on/off <mode>` | real money |
| `kill` / `clear-kill <mode>` | stop new trades / allow them again |
| `tickets`, `fill <id> <price>` | JSE orders to place and confirming them |
| `mcp` | MCP server for agents |
| `npm run desktop` | the desktop app |

## Agents (MCP)

`claude mcp add quantgent -- node /path/to/quantgent-v2/bin/quantgent.js mcp` (Codex and Assimilis: same command).
Tools: status, account (balance, positions, trades), co-pilot status, signals, research, backtest, start/stop a
mode, kill switch, activity, JSE tickets. Agents cannot change settings or switch to real money.

## Run 24/7

`deploy/quantgent.service` runs it on the VPS as its own service. The dashboard listens on 127.0.0.1; reach it with
an SSH tunnel (`ssh -L 8799:127.0.0.1:8799 your-vps`) or put HTTPS in front. IBKR's gateway needs a browser login,
so for US modes a computer you can log in from is easiest.

## Tested

83 automated tests: every mode's order flow against fake brokers (Deriv, IBKR including its "are you sure?"
confirmations, Alpaca, JSE tickets), sizing, demo/real mismatch refusal, kill switch, crash recovery, the API, the
MCP server. Live: Deriv's public data, market list, real fees and the research; the S&P 500 history test; the
dashboard opened in Chromium (desktop and phone). **Not run with real accounts**: your Deriv token, IBKR login and JSE
data are needed for that, so start on demo/paper.

Note: Deriv limits price-history requests. Running `research` downloads a lot; if Deriv throttles you, the bots
wait and retry by themselves.
