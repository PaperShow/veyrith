"""What the backtest leads us to expect, frozen at deployment: used by the strategy-failure
checks and the expected-range cone on the Portfolio page."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

import numpy as np

SEED = 20261204


def expectancy_floor(r_values: List[float], window: int = 30, pct: float = 5.0,
                     samples: int = 5000) -> Optional[float]:
    """5th percentile of the mean R over `window` trades, bootstrapped from the backtest's trades.
    A paper run whose last `window` trades average below this is unlikely to be the same strategy."""
    rs = np.array([r for r in r_values if r is not None], dtype=float)
    if len(rs) < window:
        return None
    rng = np.random.default_rng(SEED)
    means = rng.choice(rs, size=(samples, window), replace=True).mean(axis=1)
    return round(float(np.percentile(means, pct)), 4)


def build(results: Dict[str, Any], window: int = 30) -> Dict[str, Any]:
    """Baseline from a finished backtest run's results document (runner.run output)."""
    m = results.get("metrics") or {}
    wf = results.get("walk_forward") or {}
    trades = results.get("trades") or []
    # Expected range from the walk-forward out-of-sample curve when there is one: it's the honest one.
    curve = ((wf.get("oos") or {}).get("equity")) or (results.get("equity") or {}).get("equity") or []
    eq = np.array(curve, dtype=float)
    eq = eq[eq > 0]
    lr = np.diff(np.log(eq)) if len(eq) > 2 else np.array([])
    return {
        "source_period": results.get("period"),
        "cone_source": "walk_forward_oos" if (wf.get("oos") or {}).get("equity") else "full_backtest",
        "daily_mu": round(float(lr.mean()), 8) if len(lr) else 0.0,
        "daily_sigma": round(float(lr.std(ddof=0)), 8) if len(lr) else 0.0,
        "max_drawdown_pct": m.get("max_drawdown_pct"),
        "cagr_pct": m.get("cagr_pct"),
        "sharpe": m.get("sharpe"),
        "trades": m.get("trades"),
        "win_rate_pct": m.get("win_rate_pct"),
        "expectancy_r": m.get("expectancy_r"),
        "avg_hold_days": m.get("avg_hold_days"),
        "exposure_pct": m.get("exposure_pct"),
        "trades_per_year": round(m["trades"] / max(1e-9, _years(results.get("period"))), 1) if m.get("trades") else None,
        "expectancy_floor_r": expectancy_floor([t.get("r") for t in trades], window),
        "expectancy_window": window,
        "wf_passed": (wf.get("summary") or {}).get("passed"),
        "wf_windows": (wf.get("summary") or {}).get("windows"),
    }


def _years(period: Optional[Dict[str, str]]) -> float:
    if not period:
        return 0.0
    import datetime as dt
    a = dt.date.fromisoformat(period["start"])
    b = dt.date.fromisoformat(period["end"])
    return (b - a).days / 365.25
