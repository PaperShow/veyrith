# Milestone 5: Broker integration and controlled live trading

**Status:** planned · **Depends on:** M4 plus at least 2 months of clean paper trading · **Estimate:** 3–4 weeks to build, plus time for regulatory checks and a staged rollout

## 1. Goal

Connect a broker for licensed real-time data and, after staged checks, let **your own** approved deployments place real orders in **your own** account. Every order still goes through the M4 risk engine.

Success means:
- live fills match paper expectations within known bounds;
- every position has a protective stop held at the broker;
- the system fails safe when anything breaks.

## 2. Scope

### In M5

| Area | What ships |
|---|---|
| Broker connection | Zerodha Kite Connect **or** Upstox API (decision §9), with a daily login flow |
| Licensed data | A broker-backed `DataProvider`: historical EOD (replacing Yahoo Finance), live quotes over WebSocket, intraday bars |
| Execution service | A small Python service on a machine with a **static IP**. It sends approved orders and manages broker-side stops |
| Broker-side protection | Every live position has a stop held at the broker (a good-till-triggered (GTT) or stop-loss order), so stops survive our outages |
| Reconciliation | Broker orders, positions and holdings vs Veyrith's records, every 5 minutes in market hours and at end of day |
| Monitoring | Connection heartbeat, token expiry, reconciliation status and order rejections, all alerted |
| Staged rollout | Shadow → small capital → scale, each stage switched on explicitly by you and recorded |
| Audit | Append-only log of every order request, broker response and state change. Exportable trade log for tax and contract-note reconciliation |

### Not in M5

- Trading for anyone other than you. Managing other people's money brings separate SEBI licensing (PMS/RIA rules), so live trading stays owner-only.
- F&O execution (M6).
- High-frequency or intraday strategies.

## 3. Regulatory and broker checks (complete before Stage 1)

SEBI's framework for retail algorithmic trading (circular of February 2025, with exchange implementation standards) applies to API-based orders. **Verify the current rules with your broker before going live.** The points to confirm:

| Requirement (to verify) | How Veyrith meets it |
|---|---|
| API access only through the broker, with secure authentication | Broker OAuth login, plus 2FA on the broker account |
| Static IP whitelisting for API orders | The execution service runs on a VM or connection with a fixed IP, registered with the broker |
| Algo orders tagged with an identifier from the broker/exchange | The broker assigns or requires a tag; the execution service sets it on every order |
| Registration needed above an orders-per-second threshold | Veyrith places a handful of orders a day, far below any threshold. Confirm with the broker that registration isn't needed |
| Broker remains responsible for API flows | Use only the broker's documented APIs and order types |

Also confirm the broker's current API plan pricing and data terms, and NSE's rules for personal use of the data.

## 4. Architecture

```
Supabase (orders approved by risk engine, M4)
        │  poll / realtime
        ▼
Execution service (Python, static-IP VM) ──▶ Broker API (orders, GTT stops, positions, holdings)
        │            ▲                         │
        │            └──── WebSocket quotes ───┘ ──▶ live DataProvider (quotes, intraday bars)
        ▼
fills, positions, reconciliation results, audit log ──▶ Supabase ──▶ Portfolio UI
```

- **No AI in the execution path.** Claude has no tool that can place, change or cancel orders. The Analyst can only read orders and positions.
- **Order timing for swing entries:**
  - Next-open orders go in as after-market orders (AMO), or as limit orders at 09:15 with a price band.
  - A protective stop is placed the moment an entry fills.
  - Exits decided at the close are placed for the next open, the same as paper.
- **Daily broker login:** broker access tokens expire every day. You log in each morning through a "Connect broker" button. If you don't, no new orders are sent, and existing broker-side stops still protect open positions.
- **Secrets:** broker API keys and session tokens live only on the execution machine, encrypted at rest. They're never stored in Supabase in plain text and never sent to the browser.

## 5. Staged rollout

| Stage | What happens | Exit criteria (all must hold) |
|---|---|---|
| **0 Shadow** | Live quotes, real order *intents*, nothing sent. Intended orders are compared with paper | 10 sessions with every intended order matching paper |
| **1 Small live** | One deployment, small capital (e.g. ₹50k–1L), tighter limits (risk 0.5% per trade) | 30 live trades or 6 weeks; average slippage within 2× the model; zero reconciliation breaks |
| **2 Scale** | Raise capital in steps (for example ×2 every 4 weeks), more deployments | Live metrics stay inside the backtest's expected range at each step |

Each stage change needs your explicit confirmation in the UI, with a reason, and is logged. Any reconciliation break or a strategy-failure trigger (M4 §4) sends the system back to halt.

## 6. Failure handling (fail safe)

| Failure | Behaviour |
|---|---|
| Broker disconnect / API errors | Stop sending new orders; alert; broker-side stops stay active |
| Token expired (no morning login) | No new orders that day; alert at 09:00 |
| Reconciliation mismatch | Halt all deployments, alert with the difference, wait for manual resolution |
| Order rejected by the broker | Log the reason, alert, no automatic retry with changed parameters |
| Data feed stale | No signals generated; alert |
| Execution machine down | Nothing new is sent; broker-side stops protect open positions; a heartbeat alert fires |

## 7. Data provider swap

The broker's historical API replaces Yahoo Finance for EOD bars and fundamentals where the broker provides them, through the M0 `DataProvider` interface with no other code changes. This also resolves the licensing gap from M0 §7 for personal use. Check whether the terms allow showing the data to your group.

## 8. Risks

1. **Regulatory change.** Rules on retail algo trading are evolving, so re-check before each stage.
2. **Operational mistakes** such as a wrong quantity or duplicate orders. Mitigated by the risk engine, idempotency keys, a maximum order value and reconciliation.
3. **Behaviour drift** between live and backtest results. Measured in shadow mode and Stage 1 before scaling.
4. **Single point of failure** on one VM. Acceptable because the stops sit at the broker. Add a watchdog and alerts.

## 9. Decisions for you

| # | Decision | Options |
|---|---|---|
| 1 | Broker | Zerodha Kite Connect (most widely used) or Upstox (compare current API pricing and data terms) |
| 2 | Execution host with static IP | Small cloud VM in Mumbai (static IP, about ₹500–1,500 a month) or a home connection with a static IP |
| 3 | Stage 1 capital and limits | For example ₹50k–1L at 0.5% risk per trade |
| 4 | Order type for next-open entries | AMO market order, or a limit at the open with a ±0.5% band (avoids bad fills; may miss some trades) |
| 5 | Group data visibility | Whether licensed broker data may be shown to group members (check the terms) |

## 10. Build plan and acceptance

| Step | Deliverable | Done when |
|---|---|---|
| 1 | Broker client, login flow, live DataProvider | Quotes stream; EOD history matches Yahoo within adjustments |
| 2 | Execution service with a dry-run mode | Shadow mode runs 10 sessions with every intended order matching paper |
| 3 | Broker-side stops + reconciliation | Every simulated position gets a stop; injected mismatches halt and alert |
| 4 | Failure drills | Disconnect, token expiry and VM restart each fail safe, as in §6 |
| 5 | Regulatory checklist (§3) | Written confirmation from the broker on algo, IP and tagging requirements |
| 6 | Stage 1 live | Exit criteria in §5 met |
