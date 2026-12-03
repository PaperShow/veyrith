"""Portfolio-level daily simulation. Semantics are specified in docs/milestone-2-strategy-lab.md §5.

- Signals at day t's close -> entries / rule exits fill at day t+1's open (± slippage).
- Stops and targets are checked on each day's range; a gap through the stop fills at the open;
  if stop and target are both inside one day's range, the stop is assumed hit first.
- Long-only cash account; size = risk_pct of equity / (entry − stop), capped by max_position_pct.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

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
        ent[:, j] = sig["entry"].reindex(cal).fillna(False).to_numpy(bool)
        ext[:, j] = sig["exit"].reindex(cal).fillna(False).to_numpy(bool)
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
class SimResult:
    dates: pd.DatetimeIndex
    equity: np.ndarray
    invested: np.ndarray
    trades: List[dict]
    costs: Dict[str, float] = field(default_factory=dict)


def _add(totals: Dict[str, float], parts: Dict[str, float]) -> float:
    for k, v in parts.items():
        totals[k] = totals.get(k, 0.0) + v
    return sum(parts.values())


def simulate(p: Prepared, defn: Dict[str, Any], costs: CostModel, capital: float,
             start: int, end: int) -> SimResult:
    """Run the portfolio over calendar indices [start, end] inclusive."""
    stop_cfg = defn.get("stop")
    tgt_cfg = defn.get("target")
    time_stop = defn.get("time_stop")
    sizing = defn.get("sizing") or {}
    risk_pct = float(sizing.get("risk_pct", 1.0)) / 100
    max_pos = int(sizing.get("max_positions", 8))
    max_pos_pct = float(sizing.get("max_position_pct", 20)) / 100
    trail = bool(stop_cfg and stop_cfg.get("trail"))
    slip = costs.slip

    cash = float(capital)
    positions: Dict[int, Position] = {}
    pending_entries: List[int] = []
    pending_exits: Dict[int, str] = {}
    trades: List[dict] = []
    totals: Dict[str, float] = {}
    n = end - start + 1
    equity = np.zeros(n)
    invested = np.zeros(n)
    last_close = np.full(p.C.shape[1], np.nan)
    prev_equity = float(capital)

    def close_position(pos: Position, t: int, price: float, reason: str) -> None:
        nonlocal cash
        value = pos.qty * price
        sell_cost = _add(totals, costs.sell(value))
        cash += value - sell_cost
        gross_in = pos.qty * pos.entry_price
        pnl = value - sell_cost - gross_in - pos.buy_costs
        trades.append({
            "symbol": p.symbols[pos.j],
            "entry_date": p.dates[pos.entry_t].date().isoformat(),
            "exit_date": p.dates[t].date().isoformat(),
            "entry_price": round(pos.entry_price, 2),
            "exit_price": round(price, 2),
            "qty": pos.qty,
            "pnl": round(pnl, 2),
            "pnl_pct": round(pnl / (gross_in + pos.buy_costs) * 100, 2),
            "r": round(pnl / (pos.risk_per_share * pos.qty), 2) if pos.risk_per_share else None,
            "hold": t - pos.entry_t,
            "reason": reason,
            "costs": round(pos.buy_costs + sell_cost, 2),
        })
        del positions[pos.j]

    for k, t in enumerate(range(start, end + 1)):
        O, H, L, C = p.O[t], p.H[t], p.L[t], p.C[t]
        entered_today = set()

        # 1. Rule/time exits decided at yesterday's close fill at today's open.
        for j, reason in list(pending_exits.items()):
            pos = positions.get(j)
            if pos is None:
                pending_exits.pop(j)
                continue
            if not math.isnan(O[j]):
                close_position(pos, t, O[j] * (1 - slip), reason)
                pending_exits.pop(j)

        # 2. Entries decided at yesterday's close fill at today's open.
        for j in pending_entries:
            if j in positions or math.isnan(O[j]) or t == 0:
                continue
            price = O[j] * (1 + slip)
            atr_prev = p.atr[t - 1, j]
            stop = None
            if stop_cfg:
                if stop_cfg["type"] == "atr":
                    if math.isnan(atr_prev):
                        continue
                    stop = price - stop_cfg["mult"] * atr_prev
                else:
                    stop = price * (1 - stop_cfg["value"] / 100)
                if stop <= 0 or stop >= price:
                    continue
            risk_ps = (price - stop) if stop is not None else None
            qty_cap = prev_equity * max_pos_pct / price
            qty = min(prev_equity * risk_pct / risk_ps, qty_cap) if risk_ps else qty_cap
            qty = int(qty)
            # Shrink to what cash can pay for, including buy-side costs.
            while qty > 0:
                total = qty * price + sum(costs.buy(qty * price).values())
                if total <= cash:
                    break
                qty = int(qty * cash / total) if total > 0 else 0
            if qty < 1:
                continue
            value = qty * price
            bc = _add(totals, costs.buy(value))
            cash -= value + bc
            target = None
            if tgt_cfg:
                target = price + tgt_cfg["value"] * risk_ps if tgt_cfg["type"] == "r" and risk_ps \
                    else price * (1 + tgt_cfg["value"] / 100) if tgt_cfg["type"] == "pct" else None
            positions[j] = Position(j, qty, price, t, stop, target, risk_ps, bc)
            entered_today.add(j)
        pending_entries = []

        # 3. Stops and targets during the day.
        for j, pos in list(positions.items()):
            if math.isnan(L[j]):
                continue
            fresh = j in entered_today
            if pos.stop is not None:
                if not fresh and O[j] <= pos.stop:
                    close_position(pos, t, O[j] * (1 - slip), "stop")
                    continue
                if L[j] <= pos.stop:
                    close_position(pos, t, pos.stop * (1 - slip), "stop")
                    continue
            if pos.target is not None:
                if not fresh and O[j] >= pos.target:
                    close_position(pos, t, O[j] * (1 - slip), "target")
                    continue
                if H[j] >= pos.target:
                    close_position(pos, t, pos.target * (1 - slip), "target")
                    continue

        # 4. Mark to market at the close.
        valid = ~np.isnan(C)
        last_close[valid] = C[valid]
        held_value = sum(pos.qty * last_close[j] for j, pos in positions.items())
        equity[k] = cash + held_value
        invested[k] = held_value
        prev_equity = equity[k]

        if t == end:
            break

        # 5. Trailing stops, then exit decisions for tomorrow's open.
        for j, pos in positions.items():
            if trail and pos.stop is not None and not math.isnan(C[j]) and not math.isnan(p.atr[t, j]):
                if stop_cfg["type"] == "atr":
                    pos.stop = max(pos.stop, C[j] - stop_cfg["mult"] * p.atr[t, j])
                else:
                    pos.stop = max(pos.stop, C[j] * (1 - stop_cfg["value"] / 100))
            if p.exit[t, j]:
                pending_exits[j] = "rule"
            elif time_stop and (t - pos.entry_t) >= time_stop:
                pending_exits[j] = "time"

        # 6. Entry decisions for tomorrow's open, best-ranked first.
        slots = max_pos - (len(positions) - len(pending_exits))
        if slots > 0:
            cand = np.flatnonzero(p.entry[t] & valid)
            cand = [j for j in cand if j not in positions]
            if cand:
                score = np.nan_to_num(p.score[t, cand], nan=-np.inf)
                order = np.argsort(-score, kind="stable")
                pending_entries = [int(cand[i]) for i in order[:slots]]

    # Close anything still open at the final close so every trade is accounted for.
    for j, pos in list(positions.items()):
        price = last_close[j] * (1 - slip)
        close_position(pos, end, price, "end")
    equity[-1] = cash
    invested[-1] = 0.0
    return SimResult(p.dates[start:end + 1], equity, invested, trades, {k: round(v, 2) for k, v in totals.items()})
