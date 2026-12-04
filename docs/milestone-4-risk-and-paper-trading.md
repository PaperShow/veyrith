# Milestone 4: Risk engine, portfolio and paper trading

**Status:** built and migration applied (4 Dec 2026); next is the paper run (step 6). See §11 · **Depends on:** M2 (validated strategies) · **Estimate:** 2–3 weeks to build, then 1–3 months of paper trading before M5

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

## 11. Build notes and results (4 Dec 2026)

### Decisions taken for now

§9 was not answered before the build, so the build uses the **proposed** column throughout. Each one is a setting or a constant and can be changed:

| # | Decision | Used | Where to change it |
|---|---|---|---|
| 1 | Default risk limits | As in §4 | Risk profiles on the Portfolio page |
| 2 | Kill switch | Halts new entries; stops, targets and exit rules keep running | — |
| 3 | Promotion threshold | Walk-forward ≥ 60%, ≥ 100 trades, ≥ 30 out of sample | `worker/veyrith_worker/paper/gate.py` |
| 4 | Paper period before live | 2 months (a gate for M5; nothing in M4 enforces it) | — |
| 5 | Notifications | In the app; email for alerts only if SMTP is configured (`SMTP_*` in `.env`) | `.env` |
| 6 | Where the daily job runs | Inside the backtest worker on the worker machine | see "What changed" below |

### What changed from the plan

| Plan | What was built | Why |
|---|---|---|
| Gross exposure > 100% → reject | **At 100% the cash check at the fill enforces it**: the order shrinks to the cash on hand, as in the backtest. A limit below 100% resizes the order to fit, and rejects it only if under one share | Rejecting made paper diverge from the backtest for no extra safety in a cash account. With this change, limits that never bind give the **plain backtest, trade for trade** (tested) |
| Price within ±10% of the last close | Paper orders are intended at the signal close, so the band is always met; it is kept for M5's limit prices. Added a **bad-tick filter**: no entry after a one-day move beyond ±20% | The ±10% check can't fail in paper. A gap at the next open fills like the backtest does |
| NSE holiday calendar → defer | **No hard-coded holiday list.** The cycle only processes dates that have bars, so a holiday defers orders to the next session by itself. A deployment's first decision is the first session close *after* it was switched on | A wrong holiday list is worse than none. Data problems are caught separately (below) |
| Data late or broken → don't run, alert | ≥ 2 missing weekdays → `data_stale` alert. A session where > 10% of the stocks have no bar is **skipped, not processed**, with a `data_incomplete` alert; the next check retries | One missing weekday is usually a holiday |
| Daily job on the same machine as the ingest | The cycle runs **inside the backtest worker** (`python -m veyrith_worker.backtest_worker`), checked every 2 minutes. `python -m veyrith_worker.paper cycle` does the same once, for cron | It uses the same 12-year data cache and the local M3 news/events store as the backtests, which GitHub Actions doesn't have. One source of truth for signals |
| Risk profile on the deployment | The profile's limits are **copied into the deployment** when the gate passes | Editing a profile never changes a running deployment silently |
| Tables in §5 | Added `paper_trades` (closed trades) and `paper_summaries` (the daily summary). `system_state` is **per user**: the kill switch halts all of *your* deployments. An operator command halts everyone | Owner-only RLS; one user can't halt another user's deployments from the app |
| Order status `proposed` | Orders are written already decided (`approved` / `rejected`), with every check, its numbers and the inputs. They then become `filled` / `cancelled` at the next open. Stops and targets are recorded when they trigger | Proposal and decision happen in the same step |

### How it works

- **One code path.** The backtest engine's day loop was split into `Engine.fill(t)` (opens, stops, targets, mark) and `Engine.decide(t)` (exits, ranked entries) on a `Book` that can be saved and resumed. `simulate()` (backtests) and the paper cycle both call them. The risk engine plugs in between `decide` and the next open as a **gate**, in both paths.
  - Before/after the refactor, on the same data: metrics, equity curves and walk-forward are **identical** for all four templates.
  - 11 of 3,285 stored trade records changed by ₹0.01. NumPy and Python round halves differently. Trade records now round plain floats, so the backtest and the paper broker, which restores prices from JSON, agree exactly.
- **Risk engine** (`worker/veyrith_worker/risk/`): plain Python, no LLM.
  - Per order: permissions/kill switch, duplicates (idempotency key `deployment|symbol|side|session`, also unique in the database), bad-tick filter, daily-loss block, max positions, risk per trade, position size, liquidity (20-day traded value), gross exposure, sector.
  - Per deployment after each session's fills: daily loss, drawdown kill switch, strategy failure. Strategy failure fires on a drawdown beyond 1.5 × the backtest's, or a 30-trade expectancy below the backtest's bootstrapped 5th percentile.
  - Every decision is stored with its checks and inputs.
- **Promotion gate** (`paper/gate.py`): the five checks in §7, re-run by the worker, which also runs the double-slippage stress backtest. Users can only *request* a deployment (RLS); only the worker can activate one.
- **Database** (migration `20261204000000_risk_and_paper.sql`):
  - Each session is committed **atomically** by `paper_commit()`.
  - The commit is refused if the deployment moved on (no double-processing), or if you paused it or switched the kill switch while the cycle was computing. The cycle then recomputes, so the kill switch always reaches the next cycle.
  - `risk_events` is append-only: a trigger blocks edits and direct deletes.
  - Pause, resume, stop and the kill switch go through functions that require a reason and log it.
- **App:**
  - **Portfolio** page: totals, kill switch (needs a reason; releasing needs a second confirmation), daily summary, risk log.
  - Per deployment: equity against the backtest's expected range (5–95% cone from the walk-forward curve), paper vs backtest, a risk dashboard of limit usage, positions with distance to stop and target, an order blotter (click a row for its checks and inputs), closed trades, and pause/resume (second confirmation)/stop.
  - Risk-profile editor.
  - **Strategy Lab → Deploy to paper…** shows the gate checklist and blocks the request until it passes.
- **Analyst:**
  - `get_portfolio`, `get_orders` and `get_risk_events` on both backends. They query as the signed-in user, so RLS applies. The local Analyst now receives the user's session token from the app; it reads only the public anon key from `web/.env`.
  - A **Daily review** button opens the Analyst with the deployment's context.
  - The prompt says paper results are never real returns, and the Analyst never tells you to resume, stop or trade.

### Verified

| Check (§10) | Result |
|---|---|
| 1 Risk engine: a test for every check, idempotency, kill switch | `worker/tests/test_risk.py`: 21 tests |
| 2 Gate blocks deployment | Tested on the worker side (`test_paper_service.py`), plus RLS: the insert policy only accepts `pending` requests for your own finished run |
| 3 Replay reconciliation | `test_paper.py`: data revealed **one day at a time**, state through JSON every session; equal to `simulate()` with the same gate. Trades, equity, open positions and every risk decision match, with default and with tight limits. Limits that never bind equal the plain backtest. **On real data** (`python -m veyrith_worker.paper simulate`, 2 Mar–4 Dec 2026, 187 sessions): trend pullback 53/53, golden cross 8/8 and 52-week breakout 22/22 trades match exactly |
| 4 Kill switch blocks the next cycle's entries | Tested in the cycle and through the service (all buys rejected, stops and exits still fill). **UI visual check: not done yet**, because it needs the migration (below) |
| 5 Simulated breach → pause + alert | Tested: a crash pauses the deployment once, raises one `drawdown_kill` alert, and no buys follow. Stale data raises one alert |
| — | Commit payload fields match the SQL function's columns (tested). Totals: **63 tests pass** (28 from M2/M3 + 35 new) |

The migration was applied to the Supabase project on 4 Dec 2026 and smoke-tested there with a throwaway deployment:
- a session commit wrote its order and daily row;
- a repeated (stale) commit was refused;
- editing or directly deleting a risk event was blocked, while marking an alert as emailed was allowed;
- deleting the deployment removed its rows by cascade.

The updated `analyst` function is deployed.

### Findings worth deciding on

1. **Only Trend pullback passes the gate today** (walk-forward 5/8, 730 trades, 549 out of sample, 5.7% CAGR at double slippage). The 52-week breakout (3/8) and golden cross (4/8) fail walk-forward; RSI reversion fails walk-forward and the stress test.
2. **The 35% sector limit changes the strategy that the gate validated.**
   - In the 9-month real-data run it rejected **26 of 83** trend-pullback entries.
   - With 20% positions, it allows only one full-size position per sector, and Financial Services is about a quarter of the Nifty 50.
   - The backtest has no sector limit, so paper results will drift from the expectation cone for a reason that has nothing to do with the strategy.
   - Options: (a) add the risk limits to the backtest, so the gate tests what will run (recommended); (b) raise the sector limit to ~45%; (c) resize to fit instead of rejecting.
3. **Golden cross** asks for 10 positions and 2% risk per trade. The default profile cuts that to 8 and 1%: 12 entries rejected and every entry resized. Again, backtest and paper differ by design.

### Known limits

- **Adjusted prices.** Yahoo re-adjusts history after dividends and splits. Paper positions keep their actual entry price and receive no dividend cash. Reconciliation reports price differences under 0.5% as data adjustments, not drift.
- The expected-range cone assumes normally distributed daily returns from the walk-forward curve, and it doesn't include the risk limits (see finding 2).
- Sectors come from the NSE index file's industry field.
- Email alerts are sent only if `SMTP_HOST` (+ user, password, from) is set; otherwise alerts are in the app only.

### To start the paper run (step 6)

1. ~~Apply the migration and deploy the Analyst function~~ (done 4 Dec 2026).
2. Keep the worker running after market hours: `cd worker && .venv/bin/python -m veyrith_worker.backtest_worker`. It now also gates deployments and runs the daily cycle.
3. In Strategy Lab:
   - open a trend-pullback run with walk-forward on, ask the Analyst to critique it, and tick "I've read the critique";
   - choose **Deploy to paper…** and create the default risk profile;
   - the worker checks the gate, and the first decision is the first close after activation.
4. Each week, run `python -m veyrith_worker.paper reconcile <deployment-id>`. "No unexplained differences" is the step 6 criterion.

Operator commands: `python -m veyrith_worker.paper status | halt --reason … | release --reason … | cycle`.

