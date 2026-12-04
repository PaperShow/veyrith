"""Replay reconciliation: run the backtest engine over a paper period with the risk decisions that
were actually recorded, and compare its trades with the paper trades.

Differences mean the live and backtest code paths have drifted (or the data changed underneath:
Yahoo's prices are re-adjusted after dividends and splits, which shifts past prices slightly).
"""
from __future__ import annotations

from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

from ..backtest.costs import CostModel
from ..backtest.engine import Book, simulate
from .cycle import Context

PRICE_TOL_PCT = 0.5   # price differences below this are reported as data adjustments, not drift


class RecordedGate:
    """Feeds the engine the entries that were approved on each session, with their caps."""

    def __init__(self, ctx: Context, approved: Dict[str, List[Tuple[str, Optional[int]]]]):
        self.ctx = ctx
        self.approved = approved
        self.index = {s: j for j, s in enumerate(ctx.p.symbols)}
        self.signal_mismatches: List[str] = []

    def __call__(self, t: int, entries: List[int], book: Book):
        session = self.ctx.p.dates[t].date().isoformat()
        rec = self.approved.get(session, [])
        cand = {self.ctx.p.symbols[j] for j in entries}
        out = []
        for sym, cap in rec:
            if sym not in cand:
                self.signal_mismatches.append(f"{session} {sym}: approved on paper but not a candidate in the replay")
            if sym in self.index:
                out.append((self.index[sym], cap))
        return out


def _key(t: Dict[str, Any]) -> Tuple:
    return (t["symbol"], t["entry_date"], t["exit_date"], t["reason"], int(t["qty"]))


def compare(paper: List[Dict[str, Any]], replay: List[Dict[str, Any]]) -> Dict[str, Any]:
    p = {_key(t): t for t in paper}
    r = {_key(t): t for t in replay}
    only_paper = sorted(set(p) - set(r))
    only_replay = sorted(set(r) - set(p))
    price_diffs = []
    for k in sorted(set(p) & set(r)):
        for f in ("entry_price", "exit_price"):
            a, b = float(p[k][f]), float(r[k][f])
            if abs(a - b) > 0.005:
                price_diffs.append({"trade": list(k), "field": f, "paper": a, "replay": b,
                                    "diff_pct": round((b / a - 1) * 100, 3)})
    drift = bool(only_paper or only_replay or any(abs(d["diff_pct"]) >= PRICE_TOL_PCT for d in price_diffs))
    return {"paper_trades": len(paper), "replay_trades": len(replay), "matched": len(set(p) & set(r)),
            "only_paper": [list(k) for k in only_paper], "only_replay": [list(k) for k in only_replay],
            "price_differences": price_diffs, "exact": not (only_paper or only_replay or price_diffs), "drift": drift}


def replay(ctx: Context, definition: Dict[str, Any], costs: Dict[str, Any], capital: float,
           first_session: str, last_session: str,
           approved: Dict[str, List[Tuple[str, Optional[int]]]]) -> Tuple[List[Dict[str, Any]], List[str]]:
    cal = ctx.p.dates
    start = int(cal.searchsorted(pd.Timestamp(first_session)))
    end = int(cal.searchsorted(pd.Timestamp(last_session), side="right")) - 1
    g = RecordedGate(ctx, approved)
    res = simulate(ctx.p, definition, CostModel.from_dict(costs), capital, start, end, gate=g, close_at_end=False)
    return res.trades, g.signal_mismatches


def approved_from_orders(orders: List[Dict[str, Any]]) -> Dict[str, List[Tuple[str, Optional[int]]]]:
    """Approved buy orders by decision session, in decision order."""
    out: Dict[str, List[Tuple[str, Optional[int]]]] = defaultdict(list)
    for o in sorted(orders, key=lambda o: o["id"]):
        if o["side"] == "buy" and o["status"] in ("approved", "filled", "cancelled"):
            out[o["session_date"]].append((o["symbol"], o.get("max_qty")))
    return dict(out)
