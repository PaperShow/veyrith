# Milestone 4: Risk engine, portfolio and paper trading

**Status:** planned · **Depends on:** M2 (validated strategies) · **Estimate:** 2–3 weeks to build, then 1–3 months of paper trading before M5

## 1. Goal

Run validated strategies forward on new data as if trading, with no real money. Every proposed order goes through an **independent, deterministic risk engine**.

This proves three things before M5:
1. the strategy behaves live the way it did in the backtest;
2. the risk controls work;
3. the daily operating routine is reliable.

## 2. Scope

### In M4

| Area | What ships |
|---|---|
| Deployments | Promote a Strategy Lab strategy to **paper** with frozen rules, allocated capital and a risk profile |
| Promotion gate | Checks before deployment: walk-forward pass rate, minimum trades, critique reviewed, risk profile chosen |
| Daily signal job | After the EOD ingest, compute entries and exits for every deployment using **the same engine code** as backtests |
| Risk engine | Deterministic checks on every proposed order. Approves or rejects with reasons, and logs everything |
| Paper broker | Fills at the next session's open ± slippage; stops and targets checked on the day's range. Identical rules to the backtest |
| Portfolio | Positions, cash, P&L, exposure and daily snapshots per deployment and in total |
| Kill switches | Global and per-deployment pause, with a reason, from the UI or command line |
| Monitoring | Paper vs backtest comparison, drawdown alerts, automatic pause on strategy failure |
| UI | New **Portfolio** section: deployments, equity vs expectation, positions, order blotter with risk decisions, risk dashboard, kill switch |
| Analyst | Read-only tools for portfolio, orders and risk events, plus a daily review summary |

### Not in M4

Real orders (M5). Intraday execution. Shorting. Several users sharing one portfolio.

## 3. Daily cycle (EOD, matches the swing style)

```
17:00 IST  EOD ingest (M0) ───────────▶ new bars for day t
17:10      signal job  ───────────────▶ proposed orders for t+1 open (entries, exits; stops/targets already on positions)
17:11      risk engine ───────────────▶ approved / rejected (+ reason), all logged
17:15      daily summary ─────────────▶ Portfolio page + optional email/Telegram
next day   after EOD for t+1 ──────────▶ paper broker fills approved orders at t+1 open; stops/targets checked on t+1 range
```

The signal job and paper broker reuse `backtest/rules.py` and the same fill rules as `backtest/engine.py`, with one source of truth. **A reconciliation test proves it:** replaying the backtest engine over the paper period must reproduce the paper trades exactly.

## 4. Risk engine

Plain Python with no LLM. It runs before any order is accepted, in paper and, later, live.

| Check | Default (editable per risk profile) | On breach |
|---|---|---|
| Risk per trade | ≤ 1% of deployment equity (entry − stop) × qty | Reject or resize |
| Position size | ≤ 20% of deployment equity per stock | Resize |
| Max open positions | 8 per deployment | Reject |
| Sector concentration | ≤ 35% of equity per sector | Reject |
| Gross exposure | ≤ 100% (cash account, no leverage) | Reject |
| Daily loss limit | −2% of equity (realised + marked) | Block new entries for the day |
| Max drawdown (kill) | −15% from peak | Pause the deployment and alert |
| Strategy failure | Drawdown > 1.5 × the backtest's max drawdown, or a 30-trade expectancy below the backtest's 5th percentile | Auto-pause and alert |
| Liquidity | Order value ≤ 1% of 20-day average traded value | Resize or reject |
| Price sanity | Order price within ±10% of the last close and inside circuit limits | Reject |
| Duplicates | One order per deployment+symbol+side+session (idempotency key) | Reject |
| Permissions | Global switch and deployment status must allow trading | Reject |
| Calendar | NSE trading holidays | Defer |

Every decision is stored with its inputs (prices, equity, limits) so any approval or rejection can be audited later.

## 5. Data model

| Table | Purpose |
|---|---|
| `risk_profiles` | Named limit sets (above), owned per user |
| `deployments` | strategy snapshot, capital, risk profile, mode (paper / live later), status (active / paused / stopped), started_at |
| `orders` | deployment, symbol, side, qty, intended price, status (proposed → approved/rejected → filled/cancelled), reason, idempotency_key, timestamps |
| `fills` | order, price, qty, costs, filled_at |
| `positions` | deployment, symbol, qty, avg price, stop, target, opened_at |
| `portfolio_daily` | deployment, date, equity, cash, exposure, drawdown, day P&L |
| `risk_events` | append-only log of every check, breach, pause and kill switch |
| `system_state` | global kill switch, with who set it, when and why |

Row-level security is owner-only. Users can't update or delete `risk_events`; it's append-only.

## 6. Product surfaces

- **Portfolio overview:** total and per-deployment equity; equity curve against the backtest's expected range (a cone from the walk-forward distribution); today's orders.
- **Deployment detail:** positions with stop and target distance; order blotter with each risk decision and reason; trades; paper vs backtest stats.
- **Risk dashboard:** how much of each limit is used (exposure, sector, daily loss, drawdown); recent risk events.
- **Kill switch:** a prominent button that needs a reason. Resuming needs a second confirmation.
- **Strategy Lab → Deploy to paper:** shows the gate checklist and blocks deployment until it's met.

## 7. Promotion gate (Strategy Lab → paper)

All of these must be true:
1. The walk-forward pass rate is at least 60% (proposed; see §9).
2. At least 100 trades in the full backtest and at least 30 out-of-sample.
3. The strategy still beats zero after doubling slippage (stress run done automatically).
4. An Analyst critique has been generated and marked "reviewed" by you.
5. A risk profile has been chosen.

## 8. Risks

1. **The live and backtest code paths drift apart.** Prevented by shared code plus the replay-reconciliation test.
2. **Data arrives late or broken.** If the EOD ingest fails or is stale, the signal job doesn't run and an alert fires.
3. **Too much trust in paper results.** Paper fills use the open price with modelled slippage; real fills differ. M5's shadow stage measures the gap.
4. **Alert fatigue.** Alerts go out only for breaches and failures; everything else goes in the daily summary.

## 9. Decisions for you

| # | Decision | Proposed | Alternative |
|---|---|---|---|
| 1 | Default risk limits | As in §4 | Tighter for the first deployments |
| 2 | Kill switch behaviour | Halt new entries; keep stops on existing positions | Also close all positions at the next open |
| 3 | Promotion threshold | Walk-forward ≥ 60% passed, ≥ 100 trades | Stricter (≥ 70%) or require beating the NIFTY 50 |
| 4 | Paper period before live | 2 months minimum | 1 month, or 3 months |
| 5 | Notifications | Daily summary in the app + email | Telegram bot |
| 6 | Where the daily job runs | Same machine as the ingest | A VM (needed for M5 anyway) |

## 10. Build plan and acceptance

| Step | Deliverable | Done when |
|---|---|---|
| 1 | Risk engine module + tests | A unit test for every check in §4, including idempotency and the kill switch |
| 2 | Tables, deployments, promotion gate | A strategy can't be deployed unless the gate passes |
| 3 | Signal job + paper broker (shared code with the backtest) | Replay reconciliation reproduces the paper trades exactly over a test month |
| 4 | Portfolio UI + kill switch | Visual check; the kill switch blocks the next cycle's entries |
| 5 | Monitoring + alerts | A simulated breach triggers a pause and an alert |
| 6 | Paper run | ≥ 2 months with no unexplained differences and no missed daily cycles |
