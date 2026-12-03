# Milestone 2: Strategy Lab

**Status:** built (2 Dec 2026), awaiting your review of §9 decisions · **Depends on:** M0/M1 (data pipeline, Supabase, Analyst)

See §11 for what was built and the first results.

## 1. Goal

Let a trader write down a swing-trading idea as precise rules and backtest it on Indian equities with realistic costs. Then check that the result holds out-of-sample, and get an independent critique from the Analyst before trusting it.

Success looks like this: you can go from an idea ("buy pullbacks to the 50-DMA in uptrends") to a validated result in a few minutes, and the result is honest about costs and bias.

## 2. Scope

### In M2

| Area | What ships |
|---|---|
| Strategy definition | A JSON rule format for entries, exits, stops, targets, time stops, trailing stops, position sizing and ranking |
| Rule builder UI | Visual editor for the rules, plus starter templates and save/duplicate |
| Backtest engine | Portfolio-level daily simulation of long-only delivery trades on the Nifty 50, next-day-open execution and Indian cost model |
| Metrics | Returns, risk, trade statistics, exposure, cost breakdown and year-by-year comparison with the NIFTY 50 |
| Walk-forward | Rolling train/test windows with optional parameter grid; out-of-sample equity stitched together |
| Run history | Every run stored with the exact rules and settings used, so results are reproducible |
| Analyst critique | One click sends the run's rules and results to the Analyst for a bias/overfitting review |

### Not in M2 (later)

- Short selling, intraday, F&O/options strategies (M5+)
- Point-in-time index membership (see §7)
- Portfolio optimisation across several strategies (M4)
- Paper trading of a strategy (M4)
- Sharing strategies between group members (decision needed, §9)
- Tax modelling (STCG/LTCG)

## 3. User flows

1. **Start from a template or blank.** Strategy Lab → New → pick "Trend pullback", "Breakout", "RSI reversion" or "Golden cross".
2. **Edit rules.** Entry conditions (all must be true), exit conditions (any is true), stop, target, time stop and sizing.
3. **Set the test.** Period, starting capital, universe (Nifty 50 or chosen stocks), slippage and broker charges. Optionally a walk-forward setup with a small parameter grid.
4. **Run.** The run is queued and the Python worker picks it up. The page shows status and then results, usually within seconds.
5. **Read results.** Metrics tiles; equity vs NIFTY 50 and drawdown; per-year returns; walk-forward table; trade list; where the costs went.
6. **Ask for a critique.** The Analyst reviews it for look-ahead, overfitting, cost sensitivity, regime dependence and sample size, and suggests what to test next.
7. **Iterate.** Edit and run again. Earlier runs stay in history for comparison.

## 4. Strategy definition format

A strategy is one JSON document. The UI edits it, the engine executes it and the Analyst reads it.

```json
{
  "name": "Trend pullback",
  "entry": { "all": [
    { "left": {"ind": "close"}, "op": ">",  "right": {"ind": "sma", "period": 200} },
    { "left": {"ind": "close"}, "op": "<",  "right": {"ind": "sma", "period": 50, "mult": 1.02} },
    { "left": {"ind": "rsi", "period": 14}, "op": "crosses_above", "right": {"value": 40} }
  ]},
  "exit": { "any": [
    { "left": {"ind": "close"}, "op": "<", "right": {"ind": "sma", "period": 50}, "for": 2 }
  ]},
  "stop":   { "type": "atr", "mult": 2, "period": 14, "trail": false },
  "target": null,
  "time_stop": 30,
  "sizing": { "risk_pct": 1.0, "max_positions": 8, "max_position_pct": 20 },
  "rank":   { "by": {"ind": "roc", "period": 63}, "order": "desc" }
}
```

**Operands** (`ind`): `open high low close volume`, `sma(n)`, `ema(n)`, `rsi(n)`, `atr(n)`, `roc(n)` (% change over n days), `vol_sma(n)`, `bb_upper(n,k)`, `bb_lower(n,k)`, `macd`, `macd_signal`, `highest(n)` and `lowest(n)` (highest high / lowest low of the *previous* n sessions, for breakouts), or a constant `{"value": x}`. Any operand can take `mult` (for example `volume > 1.5 × vol_sma(20)`).

**Operators:** `>`, `<`, `>=`, `<=`, `crosses_above` and `crosses_below`. Any condition can take `"for": n`, meaning it must be true for n sessions in a row.

**Stops and targets:** `stop` is `atr` (mult × ATR below entry) or `pct`. With `trail: true` it moves up as price rises (never down). `target` is `r` (a multiple of initial risk) or `pct`. `time_stop` exits after N sessions.

**Sizing:** each trade risks `risk_pct` of equity between entry and stop. It's capped at `max_position_pct` of equity per stock and `max_positions` open at once. When there are more signals than free slots, `rank` decides which ones to take.

## 5. Engine semantics (how a backtest is simulated)

These rules decide whether a backtest can be trusted, so they're fixed and documented here.

**Timing: no look-ahead.**
- Signals are computed from data **up to and including day t's close**.
- Entries and rule-based exits are filled at **day t+1's open**, plus or minus slippage.
- Stops and targets are checked intraday on t+1 using that day's low and high:
  - If price **gaps through** the stop at the open, the fill is at the open, not the stop.
  - If both the stop and the target fall inside the same day's range, the engine assumes the **stop was hit first** (the conservative choice).
- Position size uses equity and ATR as of the signal day's close.
- Open positions are closed at the final close and marked `end`.

**Portfolio:** long-only cash account with no leverage. Cash must cover the position plus buy-side costs. A stock that wasn't trading on a date (not yet listed, or suspended) is skipped.

**Indian cost model** (equity delivery on NSE; defaults are editable per run, **verify against your broker's current rates**):

| Charge | Default | Applies to |
|---|---|---|
| Brokerage | ₹0 (Zerodha delivery); configurable % with ₹ cap | buy + sell |
| STT | 0.1% | buy + sell |
| Exchange transaction charge (NSE) | 0.00297% | buy + sell |
| SEBI turnover fee | ₹10 per crore (0.0001%) | buy + sell |
| Stamp duty | 0.015% | buy |
| GST | 18% of (brokerage + exchange + SEBI) | buy + sell |
| DP charge | ₹15.93 per stock per sell | sell |
| Slippage | 5 bps | buy + sell (applied to price) |

**Metrics**
- **Returns:** total return, CAGR, and per-year returns vs the NIFTY 50.
- **Risk:**
  - Annualised volatility.
  - Sharpe and Sortino ratios, using a 6.5% risk-free rate (about the Indian 1-year T-bill).
  - Max drawdown and the longest drawdown in days.
  - Calmar ratio (CAGR divided by max drawdown).
- **Trades:**
  - Number of trades and win rate.
  - Average win and average loss, as % and in R (a multiple of the risk taken at entry).
  - Profit factor and expectancy (in R).
  - Average holding period.
  - A breakdown of why trades closed: rule, stop, target, time or end.
- **Exposure:** the average share of equity that was invested.
- **Costs:** total by charge type, and the drag on CAGR (CAGR with costs vs without).
- **Benchmark:** NIFTY 50 price index, bought and held over the same period. This excludes dividends, so it understates the benchmark by about 1–1.5% a year; a total-return index can come later.

## 6. Validation: walk-forward

A single backtest over the whole period always looks better than reality. Walk-forward checks whether the idea holds on data the rules were never tuned on.

- **Windows:** rolling, by default 3 years train and 1 year test, stepping 1 year at a time.
- **Without a parameter grid:** each test year is scored as-is. This checks whether results are stable over time.
- **With a grid** (for example RSI level 35/40/45 × stop 1.5/2/2.5 ATR, up to 27 combinations):
  - Each window picks the best combination on its train years, by Sharpe and with at least 10 trades.
  - That combination is then run on the test year.
  - The test years are stitched into one **out-of-sample equity curve**.
- **Pass rule per window:** test-year return > 0 **and** Sharpe > 0. The summary reports windows passed out of the total, out-of-sample CAGR vs in-sample CAGR, and how often the chosen parameters changed. Frequent changes are a fragility warning.

## 7. Known limitations (shown in the UI next to results)

1. **Survivorship bias.** The universe is *today's* Nifty 50. Stocks that dropped out of the index (often after falling) are missing, and today's members are partly there because they went up. Backtests on this universe are **optimistic**. Fix later: point-in-time constituents from NSE's historical index files.
2. **Free data source.** Yahoo Finance prices are adjusted for splits and dividends but aren't exchange-grade. Rare bad ticks can create fake signals.
3. **Daily bars only.** Intraday stop order can't be known, hence the conservative rule in §5.
4. **No liquidity limits.** Nifty 50 stocks are liquid enough for small accounts. This would matter for a bigger universe.
5. **Price-index benchmark** (see §5).

## 8. Architecture

```
Web (Strategy Lab)                       Supabase                          Python worker (your machine)
 rule builder ── save ──────────────▶  strategies                         backtest_worker.py
 Run ─────────── insert (queued) ───▶  backtest_runs  ◀── claim (RPC) ──  polls every few seconds
 results ◀────── poll status ───────   (status, results JSON) ◀─ write ── engine: rules → signals →
 Analyst critique (run summary in prompt)                                  portfolio sim → metrics → WF
                                                                           data: cached EOD bars (10y)
```

- **Why a queue rather than an API server:** the web app only talks to Supabase. The worker can run on your Mac now and move to a small server later without changing the app, and multiple workers can run safely (claims use `FOR UPDATE SKIP LOCKED`).
- **Why a custom engine rather than VectorBT:** the rules above (next-open fills, gap-aware stops, risk-based sizing with slot limits and ranking, the Indian cost model) are hard to express exactly in VectorBT's vectorised model. A small custom engine is a few hundred lines, fully testable, and fast enough for this size (50 stocks × 10 years runs in about a second). VectorBT can still be added later for large parameter sweeps.
- **Data for backtests:** the worker keeps a daily-refreshed cache of 10+ years of adjusted bars for the universe and the NIFTY 50 index. It's fetched through the same `DataProvider` interface, so a broker feed plugs in later.

**New tables**
- `strategies`: owner, name, description, definition (JSON) and timestamps.
- `backtest_runs`: owner, strategy, and a snapshot of the definition and settings used. It also holds the status (`queued` → `running` → `done` or `failed`) and any error. Its results fields are metrics, equity curve, drawdown, benchmark, per-year returns, trades, costs and walk-forward.

Row-level security: each user sees and edits only their own strategies and runs. Only the worker (service role) writes results.

## 9. Decisions for you to review

| # | Decision | Current choice | Alternative |
|---|---|---|---|
| 1 | Who can see strategies/runs | Owner only | Everyone in the group can view; only the owner edits |
| 2 | Engine | Custom Python engine | VectorBT (faster sweeps, less control over fills) |
| 3 | Direction | Long-only delivery | Add shorts later via F&O |
| 4 | Default brokerage | ₹0 (Zerodha delivery) | ₹20/order or 0.03%, whichever is lower |
| 5 | Walk-forward pass rule | Test return > 0 and Sharpe > 0 | Must also beat the NIFTY 50 that year |
| 6 | Universe | Current Nifty 50 (survivorship-biased, flagged) | Wait for point-in-time constituents before trusting results |
| 7 | Where the worker runs | Your Mac (`python -m veyrith_worker.backtest_worker`) | Small cloud VM / Railway / Fly.io |

## 10. Build plan and acceptance criteria

| Step | Deliverable | Done when |
|---|---|---|
| 1 | Engine: rules, signals, simulation, costs, metrics | Unit tests pass: next-open fills, gap-through stops, stop-before-target, cost maths, metric maths |
| 2 | Walk-forward + CLI | `python -m veyrith_worker.backtest --template trend_pullback` prints a report |
| 3 | Supabase tables + worker queue | A run inserted from the app is picked up, executed and written back |
| 4 | Strategy Lab UI | Build, save, run, view results and history, all in the app |
| 5 | Analyst critique | One click produces a critique that cites the run's numbers |

**Overall acceptance:** the trend-pullback template runs on 10 years of Nifty 50 in under 10 seconds. Results show after-cost metrics, a NIFTY 50 comparison, walk-forward results and the survivorship warning. The same run can be reproduced exactly from its stored definition and settings.

## 11. Build notes and first results

**Status of the plan in §10:** all five steps are built.

| Step | Result |
|---|---|
| 1 Engine | `worker/veyrith_worker/backtest/`. 13 unit tests in `worker/tests/test_backtest.py` pass, covering next-open fills, signals on the last bar not traded, gap-through stops filling at the open, intraday stops, stop before target, rule and time exits, risk sizing, no look-ahead, cost arithmetic, metrics, crosses/"for N days" and validation messages |
| 2 Walk-forward + CLI | `python -m veyrith_worker.backtest --template trend_pullback [--grid path=v1,v2]` |
| 3 Queue | Migration `20261202100000_strategy_lab.sql` applied. Tested end to end: a queued run was claimed, executed in 4.1 s including walk-forward, and written back |
| 4 UI | Strategy Lab page: rule builder, test settings, grid optimiser, results, run history, saved strategies |
| 5 Critique | "Ask analyst to critique" attaches the run's rules and results. Tested: the critique cited the run's numbers and flagged single-year dependence, failing recent windows, cost sensitivity and a thin parameter grid |

**Speed:** 11 years × 50 stocks takes about 0.5 s for the main run and about 4 s with walk-forward and a 3-value grid. That's well inside the 10 s target.

**First results** (1 Jan 2016 – 2 Dec 2026, default costs, current Nifty 50, NIFTY 50 price index CAGR 11.55%, Sharpe 0.38, max drawdown −38.4%):

| Template | CAGR | Sharpe | Max DD | Trades | Walk-forward |
|---|---|---|---|---|---|
| Trend pullback | 7.32% | 0.14 | −29.6% | 725 | 5/8 |
| 52-week breakout | 4.20% | −0.13 | −29.8% | 444 | 3/8 |
| RSI mean reversion | −3.86% | −0.95 | −41.2% | 2,482 | 0/8 |
| Golden cross | 14.53% | 0.54 | −34.0% | 111 | 4/8 |

How to read this: the templates are **starting points, not edges**. Only golden cross beats the index, and it's the template most flattered by survivorship bias (slow trend-following on today's winners). RSI reversion trades so often that costs dominate: STT alone is 0.2% per round trip. This is the engine being honest, which is the point of the milestone.

**A change made during the build:** the first version of the trend-pullback template exited on "close below the 50-DMA for 3 days". Its entry allows buying slightly *below* the 50-DMA, so that exit fired almost immediately (average hold 3.5 days, −6.7% CAGR). It now exits when RSI(14) crosses above 70, the natural take-profit for a pullback entry. I chose it for its logic, not its numbers; the comparison is in the build log.

**Still open:** the decisions in §9, point-in-time index membership (§7.1), and a total-return benchmark.
