"""One backtest run: definition + settings -> the results document stored in backtest_runs."""
from __future__ import annotations

import time
from typing import Any, Dict, List, Optional

import pandas as pd

from . import ENGINE_VERSION, rules, walkforward
from .costs import CostModel
from .engine import MarketData, prepare, simulate
from .metrics import drawdown, equity_metrics, trade_metrics, yearly

DEFAULT_START = "2016-01-01"
MAX_TRADES_STORED = 2000

WARNINGS = [
    "Survivorship bias: the universe is today's Nifty 50, so stocks that left the index are missing. Results are optimistic.",
    "Benchmark is the NIFTY 50 price index (no dividends), which understates it by roughly 1–1.5% a year.",
    "Free EOD data (Yahoo Finance): adjusted but not exchange-grade.",
]


def _m3_warnings(defn: Dict[str, Any], data: MarketData) -> List[str]:
    out = []
    if rules.uses(defn, rules.NEWS_OPERANDS):
        start = data.news_start.date().isoformat() if data.news_start is not None else "not yet"
        out.append(f"News conditions only have data since news collection began ({start}); before that they are treated as unknown, so the rule cannot fire. Backtest periods before then say nothing about the news rule.")
    if rules.uses(defn, rules.EVENT_OPERANDS):
        out.append(f"Results dates come from Yahoo Finance (actual dates, not original announcements). 'Days to results' only counts down within {rules.MAX_DAYS_TO_RESULTS} sessions of the date (otherwise it reads 999) to limit look-ahead; postponed meetings are not modelled.")
    return out


def normalise_settings(s: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    s = dict(s or {})
    capital = s.get("capital", 1_000_000)
    if not isinstance(capital, (int, float)) or not 10_000 <= capital <= 1_000_000_000:
        raise rules.RuleError("Capital must be between ₹10,000 and ₹100 crore")
    try:
        start = pd.Timestamp(s.get("start") or DEFAULT_START)
        end = pd.Timestamp(s["end"]) if s.get("end") else None
    except (ValueError, TypeError):
        raise rules.RuleError("Start/end must be dates (YYYY-MM-DD)")
    wf = s.get("walk_forward") or {}
    return {
        "start": start, "end": end, "capital": float(capital),
        "costs": CostModel.from_dict(s.get("costs")),
        "symbols": s.get("symbols") or None,
        "walk_forward": {
            "enabled": bool(wf.get("enabled", True)),
            "train_years": int(wf.get("train_years", 3)),
            "test_years": int(wf.get("test_years", 1)),
            "grid": wf.get("grid") or None,
        },
    }


def _subset(data: MarketData, symbols: Optional[List[str]]) -> MarketData:
    if not symbols:
        return data
    missing = [s for s in symbols if s not in data.frames]
    if missing:
        raise rules.RuleError(f"Not in the covered universe: {', '.join(missing)}")
    return MarketData({s: data.frames[s] for s in symbols}, data.benchmark)


def run(defn: Dict[str, Any], settings: Optional[Dict[str, Any]], data: MarketData) -> Dict[str, Any]:
    t_start = time.time()
    rules.validate(defn)
    st = normalise_settings(settings)
    data = _subset(data, st["symbols"])
    cal = data.calendar
    end_ts = st["end"] or cal[-1]
    s_idx = max(int(cal.searchsorted(st["start"])), 1)
    e_idx = int(cal.searchsorted(end_ts, side="right")) - 1
    if e_idx - s_idx < 120:
        raise rules.RuleError("Test period is too short (need at least ~6 months of trading days)")
    capital, costs = st["capital"], st["costs"]

    prep = prepare(data, defn)
    res = simulate(prep, defn, costs, capital, s_idx, e_idx)
    gross = simulate(prep, defn, costs.zero(), capital, s_idx, e_idx)

    eq = pd.Series(res.equity, index=res.dates)
    bench = data.benchmark.iloc[s_idx - 1: e_idx + 1]
    bench_eq = bench / bench.iloc[0] * capital
    bench_eq = bench_eq.iloc[1:]

    m = equity_metrics(eq)
    m.update({k: v for k, v in trade_metrics(res.trades).items()})
    m["exposure_pct"] = round(float((res.invested / res.equity).mean() * 100), 2)
    gm = equity_metrics(pd.Series(gross.equity, index=gross.dates))
    m["gross_cagr_pct"] = gm.get("cagr_pct")
    m["cost_drag_pct"] = round(gm["cagr_pct"] - m["cagr_pct"], 2) if gm.get("cagr_pct") is not None and m.get("cagr_pct") is not None else None
    m["total_costs"] = round(sum(res.costs.values()), 2)
    m["slippage_est"] = round(sum(t["qty"] * (t["entry_price"] + t["exit_price"]) for t in res.trades) * costs.slip, 2)

    wf = None
    if st["walk_forward"]["enabled"]:
        w = st["walk_forward"]
        wf = walkforward.run(data, defn, costs, capital, cal[s_idx], cal[e_idx],
                             w["train_years"], w["test_years"], w["grid"])

    dd = drawdown(eq)
    return {
        "engine_version": ENGINE_VERSION,
        "period": {"start": cal[s_idx].date().isoformat(), "end": cal[e_idx].date().isoformat()},
        "universe": sorted(data.frames),
        "settings": {"capital": capital, "costs": costs.to_dict()},
        "metrics": m,
        "benchmark_metrics": equity_metrics(bench_eq),
        "equity": {
            "dates": [d.date().isoformat() for d in eq.index],
            "equity": [round(float(x), 2) for x in eq],
            "benchmark": [round(float(x), 2) for x in bench_eq.reindex(eq.index).ffill()],
            "drawdown": [round(float(x) * 100, 2) for x in dd],
        },
        "yearly": yearly(eq, bench_eq),
        "costs": res.costs,
        "trades": res.trades[-MAX_TRADES_STORED:],
        "trades_truncated": len(res.trades) > MAX_TRADES_STORED,
        "walk_forward": wf,
        "warnings": WARNINGS + _m3_warnings(defn, data),
        "runtime_s": round(time.time() - t_start, 2),
    }
