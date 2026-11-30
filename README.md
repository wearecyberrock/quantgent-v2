# Quantgent V2

A risk-gated trading engine with four trading areas, a CLI, a status page, and an **MCP server so any agent can run it**.

| Area | Trades | Venue | Strategy (default) |
|---|---|---|---|
| `deriv` | Gold (`frxXAUUSD`) multipliers; synthetic Rise/Fall available | Deriv | London breakout (H1) - a *candidate*, see below |
| `us_market` | SPY, QQQ (index ETFs) | Alpaca | Daily trend filter, long-only |
| `us_stock` | AAPL, MSFT, NVDA | Alpaca | Same filter, smaller risk and position caps |
| `jse` | NCBFG, GK, SJ | **Simulated; real orders become tickets** | Same filter |

**Everything is paper trading until a human runs `quantgent arm`.** Paper means: Deriv demo account, Alpaca paper account, simulated JSE ledger.

## Read this before using real money

- **No strategy here is proven to make money.** The daily trend filter is a *de-risking* rule with a long published record (AQR, "A Century of Evidence on Trend-Following"); it usually trades lower drawdown for lower return, not more profit. Run `quantgent backtest` on your own data first.
- Deriv's **synthetic indices are random-number generators**; Deriv says so itself. The tick strategies are kept for research and were rejected by V1's tests. Gold is a real market, which is why it is the default.
- **The JSE has no public trading API.** Armed, the `jse` area issues order *tickets* you place with your broker (Barita, JMMB Joliso...), then you confirm the fill price. The ledger only changes when you confirm.
- Measured on real data (see "What was verified").

## Quick start (on your computer)

```bash
git clone https://github.com/wearecyberrock/quantgent-v2 && cd quantgent-v2
npm install
node bin/quantgent.js init          # creates ~/.quantgent, a .env template, and prints the MCP config
# put your keys in ~/.quantgent/.env  (Deriv DEMO + Alpaca PAPER keys are enough to start)
node bin/quantgent.js doctor        # checks every key and connection; changes nothing
node bin/quantgent.js backtest us_market --years 10
node bin/quantgent.js signal us_market SPY
node bin/quantgent.js run           # engine + API + status page at http://127.0.0.1:8799
```

Optional: `npm link` so `quantgent` works anywhere.

### Keys you need

| For | Keys | Where |
|---|---|---|
| Deriv demo | `DERIV_TOKEN` (trade scope only, never payments), `DERIV_APP_ID`, `DERIV_DEMO_ACCOUNT_ID` | developers.deriv.com |
| US areas, paper | `ALPACA_KEY_ID`, `ALPACA_SECRET` | alpaca.markets (free paper account) |
| JSE data | CSVs in `~/.quantgent/data/jse/<SYMBOL>.csv` (`date,open,high,low,close`) **or** `TWELVEDATA_KEY` | your broker's price export / twelvedata.com |

### Going to real money

Do this only after the strategy has run on paper for a while and you have read `quantgent signal` / `status` / the audit log.

1. Add the live keys: `DERIV_REAL_ACCOUNT_ID`, and/or `ALPACA_LIVE_KEY_ID` + `ALPACA_LIVE_SECRET`.
2. `quantgent arm us_market` (interactive). It shows the **real account it found**, asks for the largest order, the day's loss limit and how many hours (max 168), and makes you type `ARM US_MARKET REAL MONEY`.
3. The area switches to live **only for those hours**, then returns to paper by itself. `quantgent disarm` ends it at once; `quantgent kill` stops new entries everywhere.
4. Start small. The default per-order caps (`deriv` 10 USD, `us_market` 1000, `us_stock` 500, `jse` 150000 JMD) are deliberately small; raise them in `~/.quantgent/config.json`:

```json
{ "areas": { "us_market": { "symbols": ["SPY"], "maxOrderNotional": 5000, "riskPct": 1 } } }
```

## How safety works

Every order, from the engine, an agent or a person, passes **one gate** (`src/gate.js`):

- **Paper vs live is decided in one place.** Live = the area holds a valid, signed, unexpired arm. A broker connected to real money while the area is not armed is refused, and so is a paper broker while armed, so the two cannot be confused.
- **Arming is human-only.** `quantgent arm` requires an interactive terminal and a typed phrase. The MCP server and HTTP API have no way to arm, and no route or tool places a raw order. Disarming and the kill switch are always allowed.
- **Limits stack:** the area's order cap, the arm's own order cap and daily-loss cap, and the risk engine (percent per trade, daily loss, max drawdown, trades per day, loss-streak cool-off, no martingale). Paper and live keep **separate** risk state.
- **Kill switch** blocks entries only; exits always work, so a position can be closed under a kill or after an arm expires.
- **No double orders / no blind retries.** Orders get deterministic IDs and are journaled *before* sending. An order with no recorded result blocks live trading until `quantgent reconcile`.
- **Broker-held stops:** US entries go as OTO orders (market buy + stop-loss at the broker), so the stop survives a crash. Deriv multipliers always carry a stop-loss no larger than the stake.
- **Audit log** of everything: `~/.quantgent/audit.jsonl`.

**What happens to open real positions when an arm ends** (expiry, `disarm`, or a restart): the engine goes back to paper and does **not** touch your real account any more. US positions keep their broker-held stop-loss; Deriv multipliers keep their stop-loss and take-profit, but their timed exit lives in the process, so after a restart a multiplier stays open until its SL/TP or until you close it. A Deriv order with no recorded settlement also blocks new live entries until you check the broker statement and run `quantgent reconcile --ack`. Check your broker whenever an arm ends.

For the strongest separation on a server, set `QUANTGENT_ARM_SECRET` only in your own shell and the service unit (not in the environment your agents run in), and run agents as a different OS user. See `deploy/`.

## Use it from agents (MCP)

```bash
claude mcp add quantgent -- node /absolute/path/to/quantgent-v2/bin/quantgent.js mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.quantgent]
command = "node"
args = ["/absolute/path/to/quantgent-v2/bin/quantgent.js", "mcp"]
```

In Assimilis: Settings -> Key vault and MCP servers -> add the same command. Tools: `list_areas`, `get_status`, `get_signal`, `backtest`, `start_area`, `stop_area`, `kill_switch`, `recent_activity`, `list_tickets`. Start/stop need `quantgent run` to be running (set `QUANTGENT_PORT` if you changed it).

## Where to run it

- **Locally first** (paper). `quantgent run` while you watch the status page.
- **On the VPS** for 24/7: run it as its own systemd service (`deploy/quantgent.service`), separate from Assimilis, so restarting Assimilis never interrupts a live contract. Keep the API on `127.0.0.1` and put HTTPS in front if you expose it. Never run two engines on the same broker account.

## Why it is a tool, not an agent harness

A trading loop must be deterministic and always on; a model must not sit in the order path. The engine trades by fixed rules through the gate. Agents (Hermes, Claude Code, OpenCode...) call it through MCP to look, backtest, start/stop and hit the kill switch, and can explain results. They cannot loosen a limit.

## What was verified (and what was not)

**Verified in this build:**
- 53 automated tests pass (`npm test`): gate and arming rules (tamper, expiry, caps, mode mismatch, kill, uncertain orders), risk engine, strategies, three backtesters, the Alpaca flow against a mock (OTO body, paper vs live host and key, crash-restart idempotency, reconcile), JSE ticket flow, the Deriv client and trader against a fake WebSocket (OTP validation, buy fence, multiplier sizing and stop-loss), the HTTP API (tokens, admin-only routes), and the MCP server (tool list, offline mode).
- A real smoke test: `run`, `status`, `kill`, `arm` refusing a non-interactive shell, and an MCP client over stdio.
- **Deriv public API, live:** candles download, the client connects, the strategy runs, and the backtest below.

**Real-data result (Deriv gold H1, ~1 year, 2025-11 to 2026-11, costs 0.05R/trade):** the London breakout produced **102 trades, 53.9% wins, +0.22R expectancy, positive in 4 of 6 folds**. The tool's own verdict: *no stable positive expectancy*. V1's earlier note (+0.32R, 6/6 folds on older data) is **not confirmed** on the latest year. It is promising enough to demo-test, not to trust with money.

**NOT verified (needs your keys; do these on paper first):**
- Alpaca paper/live and Deriv demo/real authenticated flows. The code follows the public docs and passed mocks, but has never talked to your accounts. `quantgent doctor` checks each one.
- Twelve Data's JSE response format and the ticker symbols (`NCBFG`, `GK`, `SJ`): check with `quantgent signal jse NCBFG`.
- Real fills, slippage, rejections, and behaviour across a market holiday.
- The systemd deployment.

## Layout

```
bin/quantgent.js        CLI
src/gate.js arm.js      the execution gate and real-money arming
src/risk.js             risk engine (ported from Quantgent V1)
src/engine/             equity + Deriv traders, supervisor, reconcile
src/brokers/            deriv (V1 client), alpaca, simulator + JSE tickets
src/strategies/         trend filter, London breakout, tick strategies
src/backtest/           equity, candle and tick backtesters
src/mcp.js http.js      MCP server and local API/status page
docs/                   SOURCES.md, RESEARCH.md
deploy/                 systemd unit and arm helper
```

Provenance: see `docs/SOURCES.md`. Rules for agents working on this repo: `AGENTS.md`.
