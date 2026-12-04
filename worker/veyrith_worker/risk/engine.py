"""The risk gate: every proposed order passes through here before it can fill.

It plugs into the backtest engine as a `Gate` (see backtest/engine.py), so the paper broker and a
replay of the backtest engine apply exactly the same decisions. Each session it:

1. runs deployment monitors on the book after the day's fills (daily loss, drawdown kill switch,
   strategy failure), which can block today's entries or pause the deployment;
2. records exit orders (exits reduce risk, so they are always approved);
3. checks each entry candidate, best-ranked first, and approves, resizes or rejects it.

Every decision is kept with its inputs (prices, equity, limits) so it can be audited later.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np

from ..backtest.engine import Book, Engine
from .profile import RiskProfile

ACTIVE = "active"


@dataclass
class MarketView:
    """Per-symbol inputs the checks need, aligned to the engine's Prepared arrays."""
    symbols: List[str]
    sectors: List[str]          # sector per symbol ("Unknown" if not known)
    close: np.ndarray           # T × N closes (Prepared.C)
    adv: np.ndarray             # T × N 20-day average traded value (₹), NaN when unknown


@dataclass
class Decision:
    session: str                # date of the close the decision was made on
    symbol: str
    side: str                   # buy | sell
    status: str                 # approved | rejected
    qty: Optional[int]          # qty as sized (entries: estimate at the close; exits: position qty)
    max_qty: Optional[int]      # cap passed to the fill, None = no cap
    intended_price: Optional[float]
    reason: str                 # short human reason (rejection / resize / exit reason)
    key: str                    # idempotency key: deployment|symbol|side|session
    checks: List[Dict[str, Any]] = field(default_factory=list)
    inputs: Dict[str, Any] = field(default_factory=dict)


@dataclass
class RiskEvent:
    session: str
    kind: str                   # daily_loss_block | drawdown_kill | strategy_failure | order_rejected | ...
    severity: str               # info | warn | alert
    message: str
    data: Dict[str, Any] = field(default_factory=dict)


def _r(x: Optional[float], nd: int = 2) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, nd)


def adv20(frames: Dict[str, Any], calendar, symbols: Sequence[str]) -> np.ndarray:
    """20-session average traded value (close × volume), aligned to the calendar."""
    out = np.full((len(calendar), len(symbols)), np.nan)
    for j, s in enumerate(symbols):
        df = frames[s]
        tv = (df["close"].astype(float) * df["volume"].astype(float)).rolling(20, min_periods=20).mean()
        out[:, j] = tv.reindex(calendar).ffill().to_numpy(float)
    return out


class RiskGate:
    """Stateful per deployment: status changes (pauses) persist across sessions, like the database row."""

    def __init__(self, profile: RiskProfile, engine: Engine, market: MarketView, deployment_id: str = "paper",
                 baseline: Optional[Dict[str, Any]] = None, status: str = ACTIVE, halted: bool = False,
                 halt_reason: str = "", recent_r: Optional[List[float]] = None,
                 existing_keys: Optional[Set[str]] = None, open_exit_keys: Optional[Dict[str, str]] = None):
        self.profile = profile
        self.eng = engine
        self.mkt = market
        self.dep = deployment_id
        self.baseline = baseline or {}
        self.status = status
        self.halted = halted
        self.halt_reason = halt_reason
        # Paper trading restores the last trades' R from state; a replay reads them from the book.
        self._recent_r = list(recent_r or [])
        self._seen_trades = 0
        self.keys: Set[str] = set(existing_keys or ())
        self.open_exit_keys: Dict[str, str] = dict(open_exit_keys or {})   # symbol -> key of its unfilled exit order
        self.decisions: List[Decision] = []
        self.events: List[RiskEvent] = []
        self.status_change: Optional[Tuple[str, str]] = None   # (new status, reason)

    # ------------------------------------------------------------------ helpers

    def key(self, symbol: str, side: str, session: str) -> str:
        return f"{self.dep}|{symbol}|{side}|{session}"

    def _session(self, t: int) -> str:
        return self.eng.p.dates[t].date().isoformat()

    def _pause(self, session: str, kind: str, message: str, data: Dict[str, Any]) -> None:
        self.events.append(RiskEvent(session, kind, "alert", message, data))
        if self.status == ACTIVE:
            self.status = "paused"
            self.status_change = ("paused", message)

    @property
    def recent_r_values(self) -> List[float]:
        return list(self._recent_r)

    def recent_r(self, book: Book) -> List[float]:
        new = book.trades[self._seen_trades:]
        self._seen_trades = len(book.trades)
        self._recent_r.extend(t["r"] for t in new if t.get("r") is not None)
        self._recent_r = self._recent_r[-max(self.profile.failure_window, 1):]
        return self._recent_r

    # ------------------------------------------------------------------ deployment monitors

    def monitor(self, t: int, book: Book) -> bool:
        """Checks on the book after session t's fills. Returns True if new entries are blocked today."""
        pr, s = self.profile, self._session(t)
        equity, prior, peak = book.prev_equity, book.prior_equity, book.peak
        day_pct = (equity / prior - 1) * 100 if prior else 0.0
        dd_pct = (equity / peak - 1) * 100 if peak else 0.0
        recent = self.recent_r(book)
        blocked = False
        was_active = self.status == ACTIVE

        if day_pct <= -pr.daily_loss_pct:
            blocked = True
            self.events.append(RiskEvent(s, "daily_loss_block", "warn",
                f"Day's loss {day_pct:.2f}% breached the {pr.daily_loss_pct:g}% daily limit: no new entries for the next session.",
                {"day_pct": _r(day_pct), "limit_pct": pr.daily_loss_pct, "equity": _r(equity), "prior_equity": _r(prior)}))

        if was_active and dd_pct <= -pr.max_drawdown_pct:
            self._pause(s, "drawdown_kill",
                f"Drawdown {dd_pct:.2f}% from peak breached the {pr.max_drawdown_pct:g}% limit. Deployment paused: no new entries; stops and exits still run.",
                {"drawdown_pct": _r(dd_pct), "limit_pct": pr.max_drawdown_pct, "equity": _r(equity), "peak": _r(peak)})

        bt_dd = self.baseline.get("max_drawdown_pct")
        if self.status == ACTIVE and bt_dd and dd_pct <= pr.failure_dd_mult * float(bt_dd):
            self._pause(s, "strategy_failure",
                f"Drawdown {dd_pct:.2f}% is beyond {pr.failure_dd_mult:g}× the backtest's worst ({bt_dd}%). Deployment paused.",
                {"drawdown_pct": _r(dd_pct), "backtest_max_dd_pct": bt_dd, "mult": pr.failure_dd_mult})

        floor = self.baseline.get("expectancy_floor_r")
        n = pr.failure_window
        if self.status == ACTIVE and floor is not None and len(recent) >= n:
            mean_r = float(np.mean(recent[-n:]))
            if mean_r < floor:
                self._pause(s, "strategy_failure",
                    f"Expectancy over the last {n} trades is {mean_r:.2f}R, below the backtest's 5th percentile ({floor:.2f}R). Deployment paused.",
                    {"expectancy_r": _r(mean_r, 3), "floor_r": floor, "window": n})
        return blocked

    # ------------------------------------------------------------------ orders

    def _record_exits(self, t: int, book: Book) -> None:
        s = self._session(t)
        live = {self.mkt.symbols[j] for j in book.pending_exits}
        # Exits filled at today's open are done; forget their keys.
        self.open_exit_keys = {sym: k for sym, k in self.open_exit_keys.items() if sym in live}
        for j, reason in book.pending_exits.items():
            sym = self.mkt.symbols[j]
            if sym in self.open_exit_keys:   # still waiting for an open price: keep the first order
                continue
            k = self.key(sym, "sell", s)
            self.keys.add(k)
            self.open_exit_keys[sym] = k
            pos = book.positions.get(j)
            self.decisions.append(Decision(
                s, sym, "sell", "approved", pos.qty if pos else None, None, _r(self.mkt.close[t, j]), reason, k,
                [{"check": "exit", "ok": True, "detail": "Exits reduce risk and are always allowed"}],
                {"close": _r(self.mkt.close[t, j])}))

    def check_entry(self, t: int, j: int, book: Book, blocked: bool,
                    batch: Dict[str, float]) -> Decision:
        pr, mkt, eng = self.profile, self.mkt, self.eng
        s, sym = self._session(t), mkt.symbols[j]
        price = float(mkt.close[t, j])
        prev = float(mkt.close[t - 1, j]) if t > 0 else float("nan")
        equity = book.prev_equity
        stop = eng.initial_stop(price, eng.p.atr[t, j])
        qty0 = eng.size(price, stop, equity) if stop is None or not math.isnan(stop) else 0
        k = self.key(sym, "buy", s)
        checks: List[Dict[str, Any]] = []
        inputs = {"close": _r(price), "prev_close": _r(prev), "stop_est": _r(stop), "equity": _r(equity),
                  "cash": _r(book.cash), "strategy_qty": qty0, "adv20": _r(mkt.adv[t, j], 0),
                  "sector": mkt.sectors[j]}

        def reject(check: str, why: str, **detail) -> Decision:
            checks.append({"check": check, "ok": False, **detail})
            return Decision(s, sym, "buy", "rejected", qty0, None, _r(price), why, k, checks, inputs)

        # Permissions
        if self.halted:
            return reject("permissions", f"Global kill switch is on{': ' + self.halt_reason if self.halt_reason else ''}")
        if self.status != ACTIVE:
            return reject("permissions", f"Deployment is {self.status}")
        checks.append({"check": "permissions", "ok": True})
        # Duplicates
        if k in self.keys:
            return reject("duplicate", "An order for this stock, side and session already exists")
        checks.append({"check": "duplicate", "ok": True})
        # Price sanity
        if math.isnan(price) or price <= 0:
            return reject("price", "No valid close price")
        move = (price / prev - 1) * 100 if prev and not math.isnan(prev) else 0.0
        if abs(move) > pr.circuit_pct:
            return reject("price", f"Signal-day move {move:+.1f}% is beyond the ±{pr.circuit_pct:g}% band (possible bad tick)",
                          value=_r(move), limit=pr.circuit_pct)
        # Paper orders are intended at the signal close, so they are always inside the ±price_band_pct
        # band; the band matters for live limit prices (M5). Next-open gaps are filled as the backtest does.
        checks.append({"check": "price", "ok": True, "value": _r(move), "limit": pr.circuit_pct,
                       "intended_vs_close_pct": 0.0, "band_pct": pr.price_band_pct})
        # Daily loss
        if blocked:
            return reject("daily_loss", f"Daily loss limit ({pr.daily_loss_pct:g}%) hit: no new entries this session")
        checks.append({"check": "daily_loss", "ok": True})
        # Strategy could not size it (stop not computable / at or above price)
        if stop is not None and (math.isnan(stop) or stop <= 0 or stop >= price):
            return reject("sizing", "Stop can't be computed for this stock yet")
        if qty0 < 1:
            return reject("sizing", "Strategy sizing gives less than one share")
        # Max open positions
        open_after = len(book.positions) - len(book.pending_exits) + int(batch["count"])
        if open_after >= pr.max_open_positions:
            return reject("max_positions", f"{open_after} positions open or approved; the limit is {pr.max_open_positions}",
                          value=open_after, limit=pr.max_open_positions)
        checks.append({"check": "max_positions", "ok": True, "value": open_after, "limit": pr.max_open_positions})

        qty, notes = qty0, []

        def cap(check: str, limit_qty: float, detail: Dict[str, Any], label: str) -> None:
            nonlocal qty
            lq = int(math.floor(limit_qty)) if not math.isnan(limit_qty) else 0
            ok = qty <= lq
            checks.append({"check": check, "ok": ok, "action": None if ok else "resize", "max_qty": lq, **detail})
            if not ok:
                notes.append(f"{label} → {lq}")
                qty = lq

        # Risk per trade
        if stop is not None:
            cap("risk_per_trade", equity * pr.risk_per_trade_pct / 100 / (price - stop),
                {"risk_value": _r(qty0 * (price - stop)), "limit_value": _r(equity * pr.risk_per_trade_pct / 100)},
                f"risk per trade ≤ {pr.risk_per_trade_pct:g}%")
        # Position size
        cap("position_size", equity * pr.max_position_pct / 100 / price,
            {"value_pct": _r(qty * price / equity * 100), "limit_pct": pr.max_position_pct},
            f"position ≤ {pr.max_position_pct:g}% of equity")
        # Liquidity
        adv = float(mkt.adv[t, j])
        if math.isnan(adv) or adv <= 0:
            return reject("liquidity", "No 20-day volume history")
        cap("liquidity", adv * pr.liquidity_pct / 100 / price,
            {"adv20": _r(adv, 0), "limit_pct": pr.liquidity_pct},
            f"order ≤ {pr.liquidity_pct:g}% of 20-day traded value")
        if qty < 1:
            return reject("sizing", "Resized below one share: " + "; ".join(notes))

        # Gross exposure (held at the close, excluding positions leaving at the next open, plus this batch).
        # At 100% this is the cash account itself: the fill can't spend more than the cash on hand and
        # shrinks the order to fit, exactly as in the backtest. Below 100% the order is resized to fit.
        held = sum(p.qty * book.last_close[i] for i, p in book.positions.items() if i not in book.pending_exits)
        room = equity * pr.max_gross_pct / 100 - held - batch["value"]
        if pr.max_gross_pct < 100:
            cap("gross_exposure", max(room, 0.0) / price,
                {"held_pct": _r(held / equity * 100), "limit_pct": pr.max_gross_pct},
                f"gross exposure ≤ {pr.max_gross_pct:g}%")
            if qty < 1:
                return reject("gross_exposure", f"No room under the {pr.max_gross_pct:g}% gross exposure limit "
                              f"({(held + batch['value']) / equity * 100:.1f}% already used)",
                              held_pct=_r((held + batch["value"]) / equity * 100), limit_pct=pr.max_gross_pct)
        else:
            checks.append({"check": "gross_exposure", "ok": True, "held_pct": _r((held + batch["value"]) / equity * 100),
                           "limit_pct": pr.max_gross_pct, "detail": "Cash account: the fill is limited to the cash on hand"})

        value = qty * price
        # Sector concentration (held at the close, excluding positions leaving at the next open, plus this batch)
        sector = mkt.sectors[j]
        held_sector = sum(p.qty * book.last_close[i] for i, p in book.positions.items()
                          if mkt.sectors[i] == sector and i not in book.pending_exits)
        sector_after = (held_sector + batch.get("sector:" + sector, 0.0) + value) / equity * 100
        if sector_after > pr.max_sector_pct:
            return reject("sector", f"{sector} would be {sector_after:.1f}% of equity; the limit is {pr.max_sector_pct:g}%",
                          value_pct=_r(sector_after), limit_pct=pr.max_sector_pct)
        checks.append({"check": "sector", "ok": True, "value_pct": _r(sector_after), "limit_pct": pr.max_sector_pct})

        batch["count"] += 1
        batch["value"] += value
        batch["sector:" + sector] = batch.get("sector:" + sector, 0.0) + value
        self.keys.add(k)
        resized = qty < qty0
        return Decision(s, sym, "buy", "approved", qty, qty if resized else None, _r(price),
                        ("Resized: " + "; ".join(notes)) if resized else "All checks passed", k, checks, inputs)

    # ------------------------------------------------------------------ Gate protocol

    def __call__(self, t: int, entries: List[int], book: Book) -> List[Tuple[int, Optional[int]]]:
        blocked = self.monitor(t, book)
        self._record_exits(t, book)
        approved: List[Tuple[int, Optional[int]]] = []
        batch: Dict[str, float] = {"count": 0.0, "value": 0.0}
        for j in entries:
            d = self.check_entry(t, j, book, blocked, batch)
            self.decisions.append(d)
            if d.status == "approved":
                approved.append((j, d.max_qty))
        return approved
