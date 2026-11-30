# Research status

| Strategy | Area | Status |
|---|---|---|
| Daily trend filter (SMA 50/200, 0.5-1% band, 3xATR stop) | us_market, us_stock, jse | Published record for trend-following in general; **not yet backtested on your data**. Expect lower drawdown, not higher return. Run `quantgent backtest <area> --years 10` (needs Alpaca keys or a CSV). |
| Gold London breakout (H1, multipliers) | deriv | V1 reported +0.32R, 6/6 positive folds, 68 trades on older data. On the latest ~1 year of Deriv candles: 102 trades, +0.22R, 4/6 folds, verdict "no stable positive expectancy". **Candidate, unconfirmed.** |
| EMA/RSI, Bollinger, Donchian, parity (Rise/Fall ticks) | deriv (optional) | V1: no out-of-sample edge. Synthetic indices are random. Research only. |

## How the backtests are kept honest
- Decisions use completed bars only; fills happen at the next open (equities) or the signal candle's close (multipliers) with costs charged.
- The equity backtest reports buy-and-hold over the same period and an in-sample / 30% holdout split, and says "no evidence" when the holdout does not beat it or when there are fewer than 10 trades.
- The candle backtest assumes the stop is hit first when one bar touches both stop and target, reports per-fold results, and refuses to call fewer than ~100 trades evidence.
- Never tune on the holdout and then quote it: pick parameters, then test once on data you did not look at.

## Next research steps
1. Run the equity backtest on 10+ years of SPY, QQQ and your three stocks with Alpaca data, and read the verdict.
2. Paper-trade each area for a few weeks and compare live decisions with `quantgent signal`.
3. Add and test a candidate Deriv strategy only against a fixed, untouched holdout.
