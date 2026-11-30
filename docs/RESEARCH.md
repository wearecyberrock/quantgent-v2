# Research

## S&P 500, 1871-2026: the US Market rule

Data: S&P 500 monthly prices and dividends (Shiller data, github.com/datasets/s-and-p-500). Rule: hold while the
month-end price is above its 10-month average, otherwise cash (earning a bond-rate proxy). 0.1% cost per switch.

| Period | Buy & hold | 10-month rule |
|---|---|---|
| 1881-2026 | 9.4%/yr, worst fall -82% | 10.8%/yr, worst fall -43% |
| 1950-2026 | 11.5%/yr, worst fall -49% | 12.2%/yr, worst fall -19% |
| last 30 years | 10.1%/yr, worst fall -49% | 11.3%/yr, worst fall -19% |
| 2010-2026 | 14.4%/yr, worst fall -19% | 12.8%/yr, worst fall -19% |

About one trade a year. Caveat: the data uses monthly AVERAGE prices, which flatters timing rules a little.
Reproduce: `quantgent backtest us_market`.

# Deriv multipliers, real fees

Data: Deriv's own H1 candles for every market that offers multipliers (18: 14 forex pairs, gold, silver, BTC, ETH),
about one year (Deriv serves no more), Dec 2025 to Nov 2026. Fees: Deriv's real commission, read from a live
proposal for each market (2-4 bps of exposure on forex, 3.5 on gold, 7.6 on BTC, 12.3 on ETH, 16.9 on silver) plus
1 bp slippage. A trade is skipped if its stop is wider than Deriv allows at x100 (1% of price).
Split: first 60% of each market = development, last 40% = holdout. Strategy settings are textbook defaults, not tuned.
Re-run any time: `quantgent research` (and `--tf h4`).

## Results (holdout, all 18 markets together)

| Strategy | H1 trades | H1 R/trade | H4 R/trade | Markets positive (H1) |
|---|---|---|---|---|
| London breakout | 1119 | -0.21 | - | 4/18 |
| Donchian 20 + 200 EMA | 1389 | -0.22 | -0.05 | 3/18 |
| EMA 20/50 + 200 EMA | 473 | -0.08 | -0.13 | 7/18 |
| RSI(2) pullback | 1628 | -0.20 | -0.08 | 2/18 |
| **Random entries** | 897 | -0.25 | -0.07 | 2/18 |

Every strategy loses after fees, and none is clearly better than random entries. Commission alone costs 0.05-0.26R
per trade at these stop sizes, which is larger than any effect the strategies show.

## Gold, where the default bots run

| Gold H1 | dev R/trade (n) | holdout R/trade (n) |
|---|---|---|
| London breakout | +0.06 (47) | +0.26 (36) |
| Donchian | +0.21 (100) | +0.13 (73) |
| RSI(2) pullback | +0.02 (81) | +0.09 (95) |
| **Random entries** | +0.10 (59) | **+0.42 (42)** |

Gold rose strongly over the year. Random entries did as well as or better than the strategies, so the gold profit
is the trend of the market, not skill. Expect it to disappear or reverse if gold stops rising.

## What would be needed to find a real edge
- Lower costs (Deriv MT5/cTrader accounts have different pricing; wider stops cut the fee per R).
- Longer history than Deriv's one year (an external data source for gold/forex), with a strict holdout.
- Forward testing on demo for months before trusting any number.

## Earlier (V1) notes
V1 reported +0.32R for the gold London breakout on older data. With Deriv's real commission on the last year it is
+0.26R on gold's holdout but -0.21R across all markets, and random entries on gold did better.
