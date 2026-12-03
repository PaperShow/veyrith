"""Performance metrics for an equity curve and its trades."""
from __future__ import annotations

from typing import Dict, List, Optional

import numpy as np
import pandas as pd

RISK_FREE = 0.065          # annual, ~Indian 1-year T-bill
PERIODS = 252


def _r(x, nd=2) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return None if np.isnan(x) or np.isinf(x) else round(x, nd)


def equity_metrics(equity: pd.Series) -> Dict[str, Optional[float]]:
    equity = equity.dropna()
    if len(equity) < 2 or equity.iloc[0] <= 0:
        return {}
    rets = equity.pct_change().dropna()
    days = (equity.index[-1] - equity.index[0]).days or 1
    total = equity.iloc[-1] / equity.iloc[0] - 1
    cagr = (equity.iloc[-1] / equity.iloc[0]) ** (365.25 / days) - 1 if equity.iloc[-1] > 0 else -1.0
    rf_d = (1 + RISK_FREE) ** (1 / PERIODS) - 1
    ex = rets - rf_d
    vol = rets.std(ddof=0) * np.sqrt(PERIODS)
    sharpe = ex.mean() / rets.std(ddof=0) * np.sqrt(PERIODS) if rets.std(ddof=0) > 0 else None
    downside = np.sqrt((np.minimum(ex, 0) ** 2).mean())
    sortino = ex.mean() / downside * np.sqrt(PERIODS) if downside > 0 else None
    peak = equity.cummax()
    dd = equity / peak - 1
    max_dd = dd.min()
    # Longest stretch (calendar days) spent below a previous peak
    longest, start = 0, None
    for d, v in dd.items():
        if v < 0 and start is None:
            start = d
        elif v >= 0 and start is not None:
            longest = max(longest, (d - start).days)
            start = None
    if start is not None:
        longest = max(longest, (dd.index[-1] - start).days)
    return {
        "total_return_pct": _r(total * 100),
        "cagr_pct": _r(cagr * 100),
        "volatility_pct": _r(vol * 100),
        "sharpe": _r(sharpe),
        "sortino": _r(sortino),
        "max_drawdown_pct": _r(max_dd * 100),
        "longest_drawdown_days": int(longest),
        "calmar": _r(cagr / abs(max_dd)) if max_dd < 0 else None,
    }


def drawdown(equity: pd.Series) -> pd.Series:
    return equity / equity.cummax() - 1


def trade_metrics(trades: List[dict]) -> Dict[str, Optional[float]]:
    if not trades:
        return {"trades": 0}
    pnl = np.array([t["pnl"] for t in trades])
    pct = np.array([t["pnl_pct"] for t in trades])
    rs = np.array([t["r"] for t in trades if t["r"] is not None])
    wins, losses = pnl > 0, pnl <= 0
    gross_win, gross_loss = pnl[wins].sum(), -pnl[losses].sum()
    reasons: Dict[str, int] = {}
    for t in trades:
        reasons[t["reason"]] = reasons.get(t["reason"], 0) + 1
    return {
        "trades": len(trades),
        "win_rate_pct": _r(wins.mean() * 100),
        "avg_win_pct": _r(pct[wins].mean()) if wins.any() else None,
        "avg_loss_pct": _r(pct[losses].mean()) if losses.any() else None,
        "avg_win_r": _r(rs[rs > 0].mean()) if (rs > 0).any() else None,
        "avg_loss_r": _r(rs[rs <= 0].mean()) if (rs <= 0).any() else None,
        "expectancy_r": _r(rs.mean()) if len(rs) else None,
        "profit_factor": _r(gross_win / gross_loss) if gross_loss > 0 else None,
        "avg_hold_days": _r(np.mean([t["hold"] for t in trades]), 1),
        "exit_reasons": reasons,
    }


def yearly(equity: pd.Series, bench: pd.Series) -> List[dict]:
    out = []
    for y in sorted(set(equity.index.year)):
        e = equity[equity.index.year == y]
        b = bench[bench.index.year == y]
        # Use the previous year's last value as the base so returns chain correctly
        e_prev = equity[equity.index.year < y]
        b_prev = bench[bench.index.year < y]
        e0 = e_prev.iloc[-1] if len(e_prev) else e.iloc[0]
        b0 = b_prev.iloc[-1] if len(b_prev) else (b.iloc[0] if len(b) else np.nan)
        out.append({
            "year": int(y),
            "strategy_pct": _r((e.iloc[-1] / e0 - 1) * 100),
            "benchmark_pct": _r((b.iloc[-1] / b0 - 1) * 100) if len(b) else None,
            "partial": bool(len(e) < 200),
        })
    return out
