"""Portfolio-level daily simulation. Semantics are specified in docs/milestone-2-strategy-lab.md §5.

- Signals at day t's close -> entries / rule exits fill at day t+1's open (± slippage).
- Stops and targets are checked on each day's range; a gap through the stop fills at the open;
  if stop and target are both inside one day's range, the stop is assumed hit first.
- Long-only cash account; size = risk_pct of equity / (entry − stop), capped by max_position_pct.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from . import rules
from .costs import CostModel


@dataclass
class MarketData:
    frames: Dict[str, pd.DataFrame]   # per-symbol adjusted OHLCV on its own trading dates
    benchmark: pd.Series              # NIFTY 50 close; its index is the trading calendar
    # M3 (optional): per-symbol events / daily news, see rules.Evaluator
    extras: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    news_start: Optional[pd.Timestamp] = None

    @property
    def calendar(self) -> pd.DatetimeIndex:
        return self.benchmark.index


@dataclass
class Prepared:
    dates: pd.DatetimeIndex
    symbols: List[str]
    O: np.ndarray
    H: np.ndarray
    L: np.ndarray
    C: np.ndarray
    entry: np.ndarray
    exit: np.ndarray
    atr: np.ndarray
    score: np.ndarray


def prepare(data: MarketData, defn: Dict[str, Any]) -> Prepared:
    """Compute every symbol's signals on its own history, then align to the calendar."""
    cal = data.calendar
    syms = sorted(data.frames)
    T, N = len(cal), len(syms)
    arr = {k: np.full((T, N), np.nan) for k in ("O", "H", "L", "C", "atr", "score")}
    ent = np.zeros((T, N), dtype=bool)
    ext = np.zeros((T, N), dtype=bool)
    for j, s in enumerate(syms):
        df = data.frames[s]
        sig = rules.signals(df, defn, getattr(data, "extras", {}).get(s))
        aligned = df.reindex(cal)
        arr["O"][:, j] = aligned["open"].to_numpy(float)
        arr["H"][:, j] = aligned["high"].to_numpy(float)
        arr["L"][:, j] = aligned["low"].to_numpy(float)
        arr["C"][:, j] = aligned["close"].to_numpy(float)
        arr["atr"][:, j] = sig["atr"].reindex(cal).to_numpy(float)
        arr["score"][:, j] = sig["score"].reindex(cal).to_numpy(float)
        ent[:, j] = sig["entry"].astype(bool).reindex(cal, fill_value=False).to_numpy(bool)
        ext[:, j] = sig["exit"].astype(bool).reindex(cal, fill_value=False).to_numpy(bool)
    return Prepared(cal, syms, arr["O"], arr["H"], arr["L"], arr["C"], ent, ext, arr["atr"], arr["score"])


@dataclass
class Position:
    j: int
    qty: int
    entry_price: float
    entry_t: int
    stop: Optional[float]
    target: Optional[float]
    risk_per_share: Optional[float]
    buy_costs: float


@dataclass
class Book:
    """Portfolio state between sessions. The backtest keeps it in memory; paper trading persists it
    (see paper/state.py) and resumes it the next day, so both run the same code path."""
    cash: float
    last_close: np.ndarray
    prev_equity: float
    positions: Dict[int, Position] = field(default_factory=dict)
    # Entries decided at a close, filled at the next open: (symbol index, qty cap from the risk gate or None)
    pending_entries: List[Tuple[int, Optional[int]]] = field(default_factory=list)
    pending_exits: Dict[int, str] = field(default_factory=dict)
    trades: List[dict] = field(default_factory=list)
    totals: Dict[str, float] = field(default_factory=dict)
    # Not used by the engine's own rules; kept for the risk engine (daily loss, drawdown from peak).
    prior_equity: float = 0.0
    peak: float = 0.0
    invested: float = 0.0

    @classmethod
    def new(cls, capital: float, n_symbols: int) -> "Book":
        c = float(capital)
        return cls(cash=c, last_close=np.full(n_symbols, np.nan), prev_equity=c, prior_equity=c, peak=c)


@dataclass
class SimResult:
    dates: pd.DatetimeIndex
    equity: np.ndarray
    invested: np.ndarray
    trades: List[dict]
    costs: Dict[str, float] = field(default_factory=dict)
    book: Optional[Book] = None


def _add(totals: Dict[str, float], parts: Dict[str, float]) -> float:
    for k, v in parts.items():
        totals[k] = totals.get(k, 0.0) + v
    return sum(parts.values())


# A risk gate sits between the engine's entry decisions and the next open's fills:
# gate(t, candidate symbol indices best-first, book) -> [(symbol index, qty cap or None)] to keep.
Gate = Callable[[int, List[int], Book], List[Tuple[int, Optional[int]]]]


class Engine:
    """One session at a time: `fill(t)` (opens, stops, targets, mark) then `decide(t)` (orders for t+1)."""

    def __init__(self, p: Prepared, defn: Dict[str, Any], costs: CostModel):
        self.p = p
        self.costs = costs
        self.stop_cfg = defn.get("stop")
        self.tgt_cfg = defn.get("target")
        self.time_stop = defn.get("time_stop")
        sizing = defn.get("sizing") or {}
        self.risk_pct = float(sizing.get("risk_pct", 1.0)) / 100
        self.max_pos = int(sizing.get("max_positions", 8))
        self.max_pos_pct = float(sizing.get("max_position_pct", 20)) / 100
        self.trail = bool(self.stop_cfg and self.stop_cfg.get("trail"))
        self.slip = costs.slip

    # ------------------------------------------------------------ helpers shared with the risk engine

    def initial_stop(self, price: float, atr_value: float) -> Optional[float]:
        """Stop for an entry at `price`, or None without a stop. NaN if it can't be computed."""
        s = self.stop_cfg
        if not s:
            return None
        if s["type"] == "atr":
            return float("nan") if math.isnan(atr_value) else price - s["mult"] * atr_value
        return price * (1 - s["value"] / 100)

    def size(self, price: float, stop: Optional[float], equity: float) -> int:
        """Strategy sizing before cash limits: risk_pct of equity at risk, capped by max_position_pct."""
        risk_ps = (price - stop) if stop is not None else None
        qty_cap = equity * self.max_pos_pct / price
        qty = min(equity * self.risk_pct / risk_ps, qty_cap) if risk_ps else qty_cap
        return int(qty)

    # ------------------------------------------------------------ the session

    def close_position(self, book: Book, pos: Position, t: int, price: float, reason: str,
                       events: Optional[List[dict]] = None) -> None:
        p = self.p
        value = pos.qty * price
        sell_cost = _add(book.totals, self.costs.sell(value))
        book.cash += value - sell_cost
        gross_in = pos.qty * pos.entry_price
        pnl = value - sell_cost - gross_in - pos.buy_costs
        # Plain floats before rounding: numpy and Python round halves differently, and the paper
        # broker (which restores prices from JSON) must produce byte-identical records.
        pnl, entry_px, exit_px = float(pnl), float(pos.entry_price), float(price)
        book.trades.append({
            "symbol": p.symbols[pos.j],
            "entry_date": p.dates[pos.entry_t].date().isoformat(),
            "exit_date": p.dates[t].date().isoformat(),
            "entry_price": round(entry_px, 2),
            "exit_price": round(exit_px, 2),
            "qty": int(pos.qty),
            "pnl": round(pnl, 2),
            "pnl_pct": round(pnl / float(gross_in + pos.buy_costs) * 100, 2),
            "r": round(pnl / float(pos.risk_per_share * pos.qty), 2) if pos.risk_per_share else None,
            "hold": int(t - pos.entry_t),
            "reason": reason,
            "costs": round(float(pos.buy_costs + sell_cost), 2),
        })
        if events is not None:
            events.append({"side": "sell", "j": pos.j, "qty": pos.qty, "price": price, "costs": sell_cost, "reason": reason})
        del book.positions[pos.j]

    def fill(self, book: Book, t: int, events: Optional[List[dict]] = None) -> None:
        """Steps 1–4 for session t: pending exits and entries at the open, stops/targets on the range,
        mark to market at the close. Appends buy/sell fill events if a list is given."""
        p, slip = self.p, self.slip
        O, H, L, C = p.O[t], p.H[t], p.L[t], p.C[t]
        entered_today = set()
        book.prior_equity = book.prev_equity

        # 1. Rule/time exits decided at yesterday's close fill at today's open.
        for j, reason in list(book.pending_exits.items()):
            pos = book.positions.get(j)
            if pos is None:
                book.pending_exits.pop(j)
                continue
            if not math.isnan(O[j]):
                self.close_position(book, pos, t, O[j] * (1 - slip), reason, events)
                book.pending_exits.pop(j)

        # 2. Entries decided at yesterday's close fill at today's open.
        for j, cap in book.pending_entries:
            if j in book.positions or math.isnan(O[j]) or t == 0:
                continue
            price = O[j] * (1 + slip)
            stop = self.initial_stop(price, p.atr[t - 1, j])
            if stop is not None and (math.isnan(stop) or stop <= 0 or stop >= price):
                continue
            risk_ps = (price - stop) if stop is not None else None
            qty = self.size(price, stop, book.prev_equity)
            if cap is not None:
                qty = min(qty, cap)
            # Shrink to what cash can pay for, including buy-side costs.
            while qty > 0:
                total = qty * price + sum(self.costs.buy(qty * price).values())
                if total <= book.cash:
                    break
                qty = int(qty * book.cash / total) if total > 0 else 0
            if qty < 1:
                continue
            value = qty * price
            bc = _add(book.totals, self.costs.buy(value))
            book.cash -= value + bc
            target = None
            tg = self.tgt_cfg
            if tg:
                target = price + tg["value"] * risk_ps if tg["type"] == "r" and risk_ps \
                    else price * (1 + tg["value"] / 100) if tg["type"] == "pct" else None
            book.positions[j] = Position(j, qty, price, t, stop, target, risk_ps, bc)
            entered_today.add(j)
            if events is not None:
                events.append({"side": "buy", "j": j, "qty": qty, "price": price, "costs": bc, "reason": "entry"})
        book.pending_entries = []

        # 3. Stops and targets during the day.
        for j, pos in list(book.positions.items()):
            if math.isnan(L[j]):
                continue
            fresh = j in entered_today
            if pos.stop is not None:
                if not fresh and O[j] <= pos.stop:
                    self.close_position(book, pos, t, O[j] * (1 - slip), "stop", events)
                    continue
                if L[j] <= pos.stop:
                    self.close_position(book, pos, t, pos.stop * (1 - slip), "stop", events)
                    continue
            if pos.target is not None:
                if not fresh and O[j] >= pos.target:
                    self.close_position(book, pos, t, O[j] * (1 - slip), "target", events)
                    continue
                if H[j] >= pos.target:
                    self.close_position(book, pos, t, pos.target * (1 - slip), "target", events)
                    continue

        # 4. Mark to market at the close.
        valid = ~np.isnan(C)
        book.last_close[valid] = C[valid]
        held_value = sum(pos.qty * book.last_close[j] for j, pos in book.positions.items())
        book.invested = held_value
        book.prev_equity = book.cash + held_value
        book.peak = max(book.peak, book.prev_equity)

    def decide(self, book: Book, t: int) -> List[int]:
        """Steps 5–6 at session t's close: trailing stops and exit decisions (applied to the book),
        then entry candidates for t+1, best-ranked first, limited to free slots. Entries are returned,
        not applied: the caller (or a risk gate) decides which go into book.pending_entries."""
        p = self.p
        C = p.C[t]
        for j, pos in book.positions.items():
            if self.trail and pos.stop is not None and not math.isnan(C[j]) and not math.isnan(p.atr[t, j]):
                if self.stop_cfg["type"] == "atr":
                    pos.stop = max(pos.stop, C[j] - self.stop_cfg["mult"] * p.atr[t, j])
                else:
                    pos.stop = max(pos.stop, C[j] * (1 - self.stop_cfg["value"] / 100))
            if p.exit[t, j]:
                book.pending_exits[j] = "rule"
            elif self.time_stop and (t - pos.entry_t) >= self.time_stop:
                book.pending_exits[j] = "time"

        slots = self.max_pos - (len(book.positions) - len(book.pending_exits))
        if slots <= 0:
            return []
        valid = ~np.isnan(C)
        cand = np.flatnonzero(p.entry[t] & valid)
        cand = [j for j in cand if j not in book.positions]
        if not cand:
            return []
        score = np.nan_to_num(p.score[t, cand], nan=-np.inf)
        order = np.argsort(-score, kind="stable")
        return [int(cand[i]) for i in order[:slots]]

    def close_all(self, book: Book, t: int) -> None:
        """Close anything still open at the last close (backtest end)."""
        for j, pos in list(book.positions.items()):
            self.close_position(book, pos, t, book.last_close[j] * (1 - self.slip), "end")
        book.invested = 0.0


def simulate(p: Prepared, defn: Dict[str, Any], costs: CostModel, capital: float,
             start: int, end: int, gate: Optional[Gate] = None, close_at_end: bool = True) -> SimResult:
    """Run the portfolio over calendar indices [start, end] inclusive.

    `gate` (optional) filters and caps each day's entries, as the paper-trading risk engine does.
    With `close_at_end=False` open positions are left open and returned in `SimResult.book`.
    """
    eng = Engine(p, defn, costs)
    book = Book.new(capital, p.C.shape[1])
    n = end - start + 1
    equity = np.zeros(n)
    invested = np.zeros(n)

    for k, t in enumerate(range(start, end + 1)):
        eng.fill(book, t)
        equity[k] = book.prev_equity
        invested[k] = book.invested
        if t == end:
            break
        entries = eng.decide(book, t)
        book.pending_entries = gate(t, entries, book) if gate else [(j, None) for j in entries]

    if close_at_end:
        eng.close_all(book, end)
        equity[-1] = book.cash
        invested[-1] = 0.0
    return SimResult(p.dates[start:end + 1], equity, invested, book.trades,
                     {k: round(v, 2) for k, v in book.totals.items()}, book)
