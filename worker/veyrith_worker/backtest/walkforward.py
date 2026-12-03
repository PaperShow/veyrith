"""Walk-forward validation: rolling train/test windows with an optional parameter grid."""
from __future__ import annotations

import copy
import itertools
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from . import rules
from .costs import CostModel
from .engine import MarketData, Prepared, prepare, simulate
from .metrics import equity_metrics, trade_metrics

MAX_COMBOS = 27
MIN_TRAIN_TRADES = 10


def _parse_path(path: str) -> List[Any]:
    return [int(p) if p.isdigit() else p for p in path.split(".")]


def set_path(defn: Dict[str, Any], path: str, value: float) -> None:
    node: Any = defn
    keys = _parse_path(path)
    try:
        for k in keys[:-1]:
            node = node[k]
        old = node[keys[-1]]
    except (KeyError, IndexError, TypeError):
        raise rules.RuleError(f"Grid parameter {path!r} doesn't exist in the strategy")
    if not isinstance(old, (int, float)) or isinstance(old, bool):
        raise rules.RuleError(f"Grid parameter {path!r} is not a number")
    node[keys[-1]] = int(value) if isinstance(old, int) and float(value).is_integer() else float(value)


def combos(defn: Dict[str, Any], grid: Optional[Dict[str, List[float]]]) -> List[Tuple[Dict[str, float], Dict[str, Any]]]:
    if not grid:
        return [({}, defn)]
    paths = list(grid)
    values = [grid[p] for p in paths]
    if any(not isinstance(v, list) or not v for v in values):
        raise rules.RuleError("Each grid parameter needs at least one value")
    out = []
    for vals in itertools.product(*values):
        d = copy.deepcopy(defn)
        for p, v in zip(paths, vals):
            set_path(d, p, v)
        rules.validate(d)
        out.append((dict(zip(paths, vals)), d))
    if len(out) > MAX_COMBOS:
        raise rules.RuleError(f"Grid has {len(out)} combinations; the limit is {MAX_COMBOS}")
    return out


def _idx_range(cal: pd.DatetimeIndex, a: pd.Timestamp, b: pd.Timestamp) -> Optional[Tuple[int, int]]:
    s = int(cal.searchsorted(a, side="left"))
    e = int(cal.searchsorted(b, side="left")) - 1
    s = max(s, 1)
    return (s, e) if e > s else None


def run(data: MarketData, defn: Dict[str, Any], costs: CostModel, capital: float,
        start: pd.Timestamp, end: pd.Timestamp, train_years: int = 3, test_years: int = 1,
        grid: Optional[Dict[str, List[float]]] = None) -> Dict[str, Any]:
    cal = data.calendar
    candidates = combos(defn, grid)
    prepared: Dict[int, Prepared] = {}

    def prep(i: int) -> Prepared:
        if i not in prepared:
            prepared[i] = prepare(data, candidates[i][1])
        return prepared[i]

    windows = []
    oos_parts: List[pd.Series] = []
    t0 = start
    while True:
        train_end = t0 + pd.DateOffset(years=train_years)
        test_end = min(train_end + pd.DateOffset(years=test_years), end + pd.Timedelta(days=1))
        if train_end >= end or (test_end - train_end).days < 120:
            break
        tr = _idx_range(cal, t0, train_end)
        te = _idx_range(cal, train_end, test_end)
        if not tr or not te:
            break

        chosen, train_m, train_trades, note = 0, {}, 0, None
        if len(candidates) > 1:
            best, best_score = None, -np.inf
            fallback, fb_score = 0, -np.inf
            for i in range(len(candidates)):
                r = simulate(prep(i), candidates[i][1], costs, capital, *tr)
                m = equity_metrics(pd.Series(r.equity, index=r.dates))
                sh = m.get("sharpe") if m.get("sharpe") is not None else -np.inf
                if sh > fb_score:
                    fallback, fb_score = i, sh
                if len(r.trades) >= MIN_TRAIN_TRADES and sh > best_score:
                    best, best_score, train_m, train_trades = i, sh, m, len(r.trades)
            if best is None:
                chosen, note = fallback, f"fewer than {MIN_TRAIN_TRADES} train trades for every combination"
            else:
                chosen = best
        else:
            r = simulate(prep(0), candidates[0][1], costs, capital, *tr)
            train_m, train_trades = equity_metrics(pd.Series(r.equity, index=r.dates)), len(r.trades)

        res = simulate(prep(chosen), candidates[chosen][1], costs, capital, *te)
        eq = pd.Series(res.equity, index=res.dates)
        m = equity_metrics(eq)
        b = data.benchmark.iloc[te[0] - 1: te[1] + 1]
        bench_ret = (b.iloc[-1] / b.iloc[0] - 1) * 100 if len(b) > 1 else None
        passed = bool((m.get("total_return_pct") or 0) > 0 and (m.get("sharpe") or 0) > 0)
        windows.append({
            "train": [cal[tr[0]].date().isoformat(), cal[tr[1]].date().isoformat()],
            "test": [cal[te[0]].date().isoformat(), cal[te[1]].date().isoformat()],
            "params": candidates[chosen][0],
            "train_sharpe": train_m.get("sharpe"),
            "train_trades": train_trades,
            "test_return_pct": m.get("total_return_pct"),
            "test_sharpe": m.get("sharpe"),
            "test_max_dd_pct": m.get("max_drawdown_pct"),
            "test_trades": len(res.trades),
            "benchmark_return_pct": round(float(bench_ret), 2) if bench_ret is not None else None,
            "passed": passed,
            "note": note,
        })
        oos_parts.append(eq.pct_change().fillna(0.0))
        t0 = t0 + pd.DateOffset(years=test_years)

    summary: Dict[str, Any] = {"windows": len(windows), "passed": sum(w["passed"] for w in windows)}
    oos = None
    if oos_parts:
        rets = pd.concat(oos_parts)
        rets = rets[~rets.index.duplicated(keep="first")]
        oos_eq = capital * (1 + rets).cumprod()
        om = equity_metrics(oos_eq)
        summary.update({"oos_cagr_pct": om.get("cagr_pct"), "oos_sharpe": om.get("sharpe"),
                        "oos_max_drawdown_pct": om.get("max_drawdown_pct")})
        if len(candidates) > 1:
            picks = [tuple(sorted(w["params"].items())) for w in windows]
            summary["param_changes"] = sum(1 for a, b in zip(picks, picks[1:]) if a != b)
        oos = {"dates": [d.date().isoformat() for d in oos_eq.index], "equity": [round(float(x), 2) for x in oos_eq]}
    return {
        "train_years": train_years, "test_years": test_years,
        "grid": grid or {}, "combinations": len(candidates),
        "windows": windows, "summary": summary, "oos": oos,
    }
