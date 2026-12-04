"""A deployment's Book (cash, positions, pending orders) as JSON, so the next session can resume it.

Positions and pending orders are stored by symbol and date, not by array index, because the
engine's arrays are rebuilt from fresh data every day.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ..backtest.engine import Book, Position, Prepared

STATE_VERSION = 1


class StateError(RuntimeError):
    pass


def _f(x: Optional[float]) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) else x


def dump(book: Book, p: Prepared, entry_keys: Dict[str, str], exit_keys: Dict[str, str],
         recent_r: List[float], trades_total: int) -> Dict[str, Any]:
    syms = p.symbols
    return {
        "version": STATE_VERSION,
        "cash": float(book.cash),
        "prev_equity": float(book.prev_equity),
        "prior_equity": float(book.prior_equity),
        "peak": float(book.peak),
        "invested": float(book.invested),
        "totals": {k: float(v) for k, v in book.totals.items()},
        "positions": [{
            "symbol": syms[j],
            "qty": int(pos.qty),
            "entry_price": float(pos.entry_price),
            "entry_date": p.dates[pos.entry_t].date().isoformat(),
            "stop": _f(pos.stop),
            "target": _f(pos.target),
            "risk_per_share": _f(pos.risk_per_share),
            "buy_costs": float(pos.buy_costs),
        } for j, pos in sorted(book.positions.items())],
        "pending_entries": [{"symbol": syms[j], "cap": cap, "key": entry_keys.get(syms[j])}
                            for j, cap in book.pending_entries],
        "pending_exits": [{"symbol": syms[j], "reason": r, "key": exit_keys.get(syms[j])}
                          for j, r in sorted(book.pending_exits.items())],
        "recent_r": [float(r) for r in recent_r],
        "trades_total": int(trades_total),
    }


def load(state: Dict[str, Any], p: Prepared, upto: int) -> Tuple[Book, Dict[str, str], Dict[str, str]]:
    """Rebuild the Book as it was after session index `upto - 1`. Returns (book, entry keys, exit keys)."""
    if state.get("version") != STATE_VERSION:
        raise StateError(f"Unsupported state version {state.get('version')}")
    index = {s: j for j, s in enumerate(p.symbols)}

    def j_of(sym: str) -> int:
        if sym not in index:
            raise StateError(f"{sym} is held or pending but missing from today's data")
        return index[sym]

    n = len(p.symbols)
    # The engine's last_close is the last valid close seen so far.
    last_close = pd.DataFrame(p.C[:upto]).ffill().to_numpy()[-1] if upto > 0 else np.full(n, np.nan)
    book = Book(cash=state["cash"], last_close=last_close.astype(float).copy(), prev_equity=state["prev_equity"],
                prior_equity=state["prior_equity"], peak=state["peak"], invested=state.get("invested", 0.0),
                totals=dict(state.get("totals") or {}))
    for ps in state.get("positions", []):
        j = j_of(ps["symbol"])
        d = pd.Timestamp(ps["entry_date"])
        if d not in p.dates:
            raise StateError(f"{ps['symbol']}: entry date {ps['entry_date']} is not in the data calendar")
        book.positions[j] = Position(j, ps["qty"], ps["entry_price"], int(p.dates.get_loc(d)), ps["stop"],
                                     ps["target"], ps["risk_per_share"], ps["buy_costs"])
    book.pending_entries = [(j_of(e["symbol"]), e["cap"]) for e in state.get("pending_entries", [])]
    book.pending_exits = {j_of(e["symbol"]): e["reason"] for e in state.get("pending_exits", [])}
    entry_keys = {e["symbol"]: e["key"] for e in state.get("pending_entries", []) if e.get("key")}
    exit_keys = {e["symbol"]: e["key"] for e in state.get("pending_exits", []) if e.get("key")}
    return book, entry_keys, exit_keys
