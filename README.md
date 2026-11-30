# Quantgent V2

A fully automatic **Deriv** trading bot. It runs several bots at once (one per market and strategy), trades
**multipliers with a stop-loss on every trade**, and switches between your demo and real account with one command.
It also has a research lab that tests every strategy on every Deriv market with Deriv's real fees, and an MCP server
so your agents (Claude Code, Codex, OpenCode, Hermes / Assimilis) can run it.

> **Straight answer first: no strategy here has been shown to win after Deriv's fees.** I tested 5 strategies on
> 18 Deriv markets (forex, gold, silver, BTC, ETH) over the last year with Deriv's real commission. All of them lost
> money overall, and none beat random entries by a margin you could trust. On gold the default bots made money,
> but **random entries on gold made money too**: gold rose a lot this year. That is the market, not a skill the bot
> has, and it can reverse. Details and how to re-check it yourself: `docs/RESEARCH.md` and `quantgent research`.
> Run it on your **demo** account first.

## What it does

- **Bots (default):** gold (`frxXAUUSD`) London breakout and gold Donchian breakout, both on 1-hour candles.
  Add or change bots in `~/.quantgent/config.json`. Strategies: `london_breakout`, `donchian_trend`, `ema_cross`.
- **Every trade:** a Deriv multiplier with a stop-loss sized so that being stopped out loses your chosen risk (default
  **2% of the balance**), a take-profit at 2x that, and a time exit. It uses the smallest multiplier Deriv allows
  (x100 on most markets) and the broker's own multiplier list. It skips a trade whose stop Deriv cannot accept.
- **Runs by itself:** reads each candle as it closes, trades, settles, reconnects. Up to 3 positions open at once.
- **Protection you can change:** daily loss stop (10%), maximum drawdown (35%), pause after 6 losses in a row,
  kill switch. All are settings, not code (see Settings).

## Set it up (about 10 minutes)

1. Install Node.js 20 or newer, then:
   ```bash
   git clone https://github.com/wearecyberrock/quantgent-v2 && cd quantgent-v2
   npm install
   node bin/quantgent.js init
   ```
2. Deriv: log in at developers.deriv.com, create an **App ID**, and a **personal access token with Trade scope**
   (never tick Payments/Withdraw). Note your demo account ID (VRTC...) and real account ID (CR...).
3. Put them in `~/.quantgent/.env`:
   ```
   DERIV_TOKEN=your-token
   DERIV_APP_ID=your-app-id
   DERIV_DEMO_ACCOUNT_ID=VRTC1234567
   DERIV_REAL_ACCOUNT_ID=CR1234567
   ```
4. Check it: `node bin/quantgent.js doctor`
5. Start it (demo): `node bin/quantgent.js run`, then open http://127.0.0.1:8799 (token is in `~/.quantgent/api.token`).

## Real money

```bash
node bin/quantgent.js live on deriv          # shows the real account and balance, asks y/N
node bin/quantgent.js live on deriv --yes    # no prompt
node bin/quantgent.js live off               # back to demo
```

Optional extra caps: `--max-order 50` (largest stake), `--max-daily-loss 100`, `--hours 24` (switches itself off).
The running bot moves to the real account within a minute. Agents cannot switch to real money (no MCP tool does it).

## Commands

| | |
|---|---|
| `run` | start the bots, the API and the status page |
| `status` | demo/live, each bot's state, today's P&L |
| `signal deriv` | what each bot sees right now |
| `research [--markets frxXAUUSD,frxEURUSD] [--tf h4]` | test strategies on Deriv data with real fees vs random |
| `backtest deriv` | research for your configured bots only |
| `live on/off` | real money on or off |
| `kill` / `clear-kill deriv` | stop all new trades / allow them again |
| `reconcile [--ack]` | after a crash mid-trade: check the Deriv statement, then acknowledge |
| `mcp` | MCP server for agents |

## Settings (`~/.quantgent/config.json`)

```json
{
  "areas": {
    "deriv": {
      "bots": [
        { "symbol": "frxXAUUSD", "strategy": "london_breakout", "granularity": 3600 },
        { "symbol": "frxGBPUSD", "strategy": "ema_cross", "granularity": 14400 }
      ],
      "maxOpenPositions": 3,
      "maxOrderNotional": 1000,
      "risk": { "maxStakePctPerTrade": 2, "dailyLossLimitPct": 10, "maxDrawdownPct": 35, "maxConsecutiveLosses": 6 }
    }
  }
}
```

`maxStakePctPerTrade` is the money lost if a trade hits its stop, as a % of the balance. Set the limits as high
as you like; to effectively turn one off, set it to 100 (percent) or 1000 (trades).

## Agents (MCP)

```bash
claude mcp add quantgent -- node /absolute/path/quantgent-v2/bin/quantgent.js mcp
```
Codex: `[mcp_servers.quantgent]` with `command = "node"` and `args = ["/absolute/path/quantgent-v2/bin/quantgent.js", "mcp"]`.
Assimilis: Settings -> Key vault and MCP servers, same command.
Tools: `list_areas`, `get_status`, `get_signal`, `research`, `backtest`, `start_area`, `stop_area`, `kill_switch`,
`recent_activity`, `list_tickets`.

## Run it 24/7 on the VPS

Use `deploy/quantgent.service` (its own service, separate from Assimilis). Keep the API on 127.0.0.1.
Never run two copies on the same Deriv account.

## Other markets (off by default)

The code still has US stocks/ETFs (Alpaca, which needs a US-eligible account) and the Jamaica Stock Exchange (no
public trading API, so it makes order tickets you place with your broker). Turn one on with
`{ "areas": { "jse": { "enabled": true } } }`. Minara was looked at and is not used: it trades crypto on its own
platform, not Deriv (your fork is `wearecyberrock/minara-skills`).

## What was tested

- 56 automated tests (`npm test`): sizing (the stop loses exactly the risk; impossible stops are refused), the
  real-money switch, kill switch, crash recovery, the Deriv client against a fake Deriv, multi-bot non-blocking
  trading, the lab, the API and the MCP server.
- **Live against Deriv's public API:** market list, real multiplier ranges, real commissions, a year of candles for
  18 markets, the research results above, the running bots reading candles, and `signal`.
- **Not tested here:** your demo/real account (needs your token). The demo run is how you check order placement,
  fills and settlement before real money.

## Safety notes that matter with real money

- If the bot restarts while a trade is open, Deriv still has its stop-loss and take-profit, but the time exit is lost:
  close it in Deriv if needed. A trade whose result was not recorded pauses real trading until `quantgent reconcile --ack`.
- Deriv's synthetic indices (Volatility, Boom/Crash...) are random-number generators; the bot does not trade them.
  Martingale (doubling after losses) is not included: on these markets it raises the chance of losing everything.
