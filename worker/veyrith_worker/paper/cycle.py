"""The daily paper-trading cycle for one deployment, independent of the database.

For each new session t (in order) it runs exactly what the backtest runs for that day:
  engine.fill(t)    pending orders fill at t's open; stops/targets on t's range; mark at t's close
  engine.decide(t)  exit decisions and ranked entry candidates for t+1
  risk gate         monitors (daily loss, drawdown kill, strategy failure), then approve/resize/reject
and returns one payload per session for the database (orders, fills, trades, positions, daily
snapshot, risk events, the resumable state). Replaying `simulate()` with the same gate over the
paper period must reproduce the same trades: see tests/test_paper.py.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

from ..backtest.costs import CostModel
from ..backtest.engine import Book, Engine, MarketData, Prepared, prepare
from ..risk.engine import MarketView, RiskEvent, RiskGate, adv20
from ..risk.profile import RiskProfile
from . import state as st

IST = timezone(timedelta(hours=5, minutes=30))
MARKET_CLOSE = time(15, 30)
# Skip (and alert) a session where more than this share of the deployment's stocks have no bar.
MAX_MISSING_SHARE = 0.10


class CycleError(RuntimeError):
    pass


@dataclass
class Deployment:
    id: str
    definition: Dict[str, Any]
    costs: Dict[str, Any]
    capital: float
    universe: List[str]
    limits: Dict[str, Any]
    baseline: Dict[str, Any]
    first_session: str                      # first session whose close is used for decisions
    status: str = "active"                  # active | paused | stopped
    halted: bool = False
    halt_reason: str = ""
    state: Optional[Dict[str, Any]] = None
    last_session: Optional[str] = None


@dataclass
class SessionOutput:
    session: str
    orders: List[Dict[str, Any]] = field(default_factory=list)
    order_updates: List[Dict[str, Any]] = field(default_factory=list)
    fills: List[Dict[str, Any]] = field(default_factory=list)
    trades: List[Dict[str, Any]] = field(default_factory=list)
    positions: List[Dict[str, Any]] = field(default_factory=list)
    daily: Dict[str, Any] = field(default_factory=dict)
    events: List[Dict[str, Any]] = field(default_factory=list)
    status_change: Optional[Dict[str, str]] = None
    state: Dict[str, Any] = field(default_factory=dict)

    def payload(self, deployment_id: str, expected_last: Optional[str]) -> Dict[str, Any]:
        return {"deployment_id": deployment_id, "session": self.session, "expected_last_session": expected_last,
                "orders": self.orders, "order_updates": self.order_updates, "fills": self.fills,
                "trades": self.trades, "positions": self.positions, "daily": self.daily,
                "events": self.events, "status_change": self.status_change, "state": self.state}


def first_session_after(activated_at: datetime) -> date:
    """The first weekday whose close (15:30 IST) is after activation, so a deployment can never act
    on a price that was already known when it was switched on. Holidays roll forward naturally:
    the cycle only processes dates that have bars."""
    t = activated_at.astimezone(IST)
    d = t.date() if t.time() < MARKET_CLOSE else t.date() + timedelta(days=1)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def expected_latest_session(now: datetime) -> date:
    """The most recent weekday whose EOD bar should exist by `now` (bars settle ~15:45 IST)."""
    t = now.astimezone(IST)
    d = t.date() if (t.hour, t.minute) >= (16, 30) else t.date() - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


def _r(x: Optional[float], nd: int = 2) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, nd)


class Context:
    """Prepared arrays for one (definition, universe), shared by deployments of the same strategy."""

    def __init__(self, data: MarketData, definition: Dict[str, Any], universe: List[str], sectors: Dict[str, str]):
        syms = [s for s in universe if s in data.frames]
        self.missing_symbols = [s for s in universe if s not in data.frames]
        sub = MarketData({s: data.frames[s] for s in syms}, data.benchmark,
                         {s: v for s, v in (data.extras or {}).items() if s in syms}, data.news_start)
        self.p: Prepared = prepare(sub, definition)
        self.market = MarketView(self.p.symbols, [sectors.get(s, "Unknown") for s in self.p.symbols],
                                 self.p.C, adv20(sub.frames, sub.calendar, self.p.symbols))


def _positions(book: Book, p: Prepared, t: int, mkt: MarketView) -> List[Dict[str, Any]]:
    out = []
    for j, pos in sorted(book.positions.items()):
        last = book.last_close[j]
        out.append({
            "symbol": p.symbols[j], "qty": pos.qty, "avg_price": _r(pos.entry_price, 4),
            "stop": _r(pos.stop, 4), "target": _r(pos.target, 4),
            "opened_on": p.dates[pos.entry_t].date().isoformat(),
            "last_close": _r(last, 4), "market_value": _r(pos.qty * last),
            "unrealised_pnl": _r(pos.qty * (last - pos.entry_price) - pos.buy_costs),
            "risk_per_share": _r(pos.risk_per_share, 4), "sector": mkt.sectors[j],
            "pending_exit": book.pending_exits.get(j),
        })
    return out


def run(dep: Deployment, ctx: Context, until: Optional[pd.Timestamp] = None) -> List[SessionOutput]:
    """Process every session after dep.last_session (from dep.first_session), up to `until`."""
    p, mkt = ctx.p, ctx.market
    cal = p.dates
    first = pd.Timestamp(dep.first_session)
    last = pd.Timestamp(dep.last_session) if dep.last_session else None
    todo = [t for t in range(len(cal)) if cal[t] >= first and (last is None or cal[t] > last)
            and (until is None or cal[t] <= until)]
    if not todo:
        return []
    if dep.status == "stopped" and dep.state and not dep.state.get("positions") and not dep.state.get("pending_exits"):
        return []   # stopped and flat: nothing left to manage

    eng = Engine(p, dep.definition, CostModel.from_dict(dep.costs))
    t0 = todo[0]
    if dep.state:
        book, entry_keys, exit_keys = st.load(dep.state, p, t0)
        recent_r, trades_total = list(dep.state.get("recent_r", [])), int(dep.state.get("trades_total", 0))
    else:
        book, entry_keys, exit_keys = Book.new(dep.capital, len(p.symbols)), {}, {}
        recent_r, trades_total = [], 0
    gate = RiskGate(RiskProfile.from_dict(dep.limits), eng, mkt, dep.id, dep.baseline, dep.status,
                    dep.halted, dep.halt_reason, recent_r=recent_r, open_exit_keys=exit_keys)

    outputs: List[SessionOutput] = []
    universe_n = len(p.symbols) + len(ctx.missing_symbols)
    for t in todo:
        session = cal[t].date().isoformat()
        out = SessionOutput(session)

        # Broken data: don't trade on it, don't advance; the next run retries.
        missing = [p.symbols[j] for j in range(len(p.symbols)) if math.isnan(p.C[t, j])] + ctx.missing_symbols
        if universe_n and len(missing) / universe_n > MAX_MISSING_SHARE:
            raise CycleError(f"{session}: {len(missing)} of {universe_n} stocks have no bar ({', '.join(missing[:6])}…)")

        # Fills at t's open / range, then the close.
        events: List[Dict[str, Any]] = []
        n_trades = len(book.trades)
        prev_entry_keys, prev_exit_keys = dict(entry_keys), dict(gate.open_exit_keys)
        pending_before = [p.symbols[j] for j, _ in book.pending_entries]
        eng.fill(book, t, events)

        filled_buys = set()
        for ev in events:
            sym = p.symbols[ev["j"]]
            if ev["side"] == "buy":
                key = prev_entry_keys.get(sym) or gate.key(sym, "buy", "untracked")
                filled_buys.add(sym)
                out.order_updates.append({"key": key, "status": "filled", "fill_price": _r(ev["price"], 4),
                                          "fill_qty": ev["qty"], "reason": "Filled at the open"})
            elif ev["reason"] in ("rule", "time", "stopped") and sym in prev_exit_keys:
                key = prev_exit_keys[sym]
                out.order_updates.append({"key": key, "status": "filled", "fill_price": _r(ev["price"], 4),
                                          "fill_qty": ev["qty"], "reason": "Filled at the open"})
            else:
                # Stop or target: standing orders that live on the position, recorded when they trigger.
                key = f"{dep.id}|{sym}|sell|{session}|{ev['reason']}"
                out.orders.append({"key": key, "session": session, "symbol": sym, "side": "sell",
                                   "status": "filled", "qty": ev["qty"], "max_qty": None,
                                   "intended_price": _r(ev["price"], 4), "fill_price": _r(ev["price"], 4),
                                   "reason": f"{ev['reason'].capitalize()} triggered",
                                   "checks": [{"check": "exit", "ok": True, "detail": "Standing stop/target on the position"}],
                                   "inputs": {}})
            out.fills.append({"order_key": key, "symbol": sym, "side": ev["side"], "qty": ev["qty"],
                              "price": _r(ev["price"], 4), "costs": _r(ev["costs"]), "session": session,
                              "reason": ev["reason"]})
        for sym in pending_before:
            if sym not in filled_buys and sym in prev_entry_keys:
                out.order_updates.append({"key": prev_entry_keys[sym], "status": "cancelled", "fill_price": None,
                                          "fill_qty": None, "reason": "Not filled at the open (no price, stop not valid, or not enough cash)"})

        # Decisions for t+1.
        entries = eng.decide(book, t)
        if gate.status == "stopped":
            for j in book.positions:
                book.pending_exits.setdefault(j, "stopped")
        gate.decisions.clear()
        gate.events.clear()
        gate.status_change = None
        book.pending_entries = gate(t, entries, book)

        entry_keys = {d.symbol: d.key for d in gate.decisions if d.side == "buy" and d.status == "approved"}
        for d in gate.decisions:
            out.orders.append({"key": d.key, "session": d.session, "symbol": d.symbol, "side": d.side,
                               "status": d.status, "qty": d.qty, "max_qty": d.max_qty,
                               "intended_price": d.intended_price, "fill_price": None, "reason": d.reason,
                               "checks": d.checks, "inputs": d.inputs})
            if d.status == "rejected":
                gate.events.append(RiskEvent(session, "order_rejected", "info",
                                             f"{d.symbol} buy rejected: {d.reason}", {"key": d.key}))
        out.events = [{"session": e.session, "kind": e.kind, "severity": e.severity, "message": e.message, "data": e.data}
                      for e in gate.events]
        if gate.status_change:
            out.status_change = {"status": gate.status_change[0], "reason": gate.status_change[1]}

        new_trades = book.trades[n_trades:]
        trades_total += len(new_trades)
        out.trades = new_trades
        out.positions = _positions(book, p, t, mkt)
        eq = book.prev_equity
        out.daily = {
            "session": session, "equity": _r(eq), "cash": _r(book.cash), "invested": _r(book.invested),
            "exposure_pct": _r(book.invested / eq * 100 if eq else 0.0), "peak": _r(book.peak),
            "drawdown_pct": _r((eq / book.peak - 1) * 100 if book.peak else 0.0),
            "day_pnl": _r(eq - book.prior_equity), "day_pnl_pct": _r((eq / book.prior_equity - 1) * 100 if book.prior_equity else 0.0),
            "realised_pnl": _r(sum(tr["pnl"] for tr in new_trades)), "open_positions": len(book.positions),
            "costs_total": _r(sum(book.totals.values())),
        }
        out.state = st.dump(book, p, entry_keys, gate.open_exit_keys, gate.recent_r_values, trades_total)
        outputs.append(out)
    return outputs
