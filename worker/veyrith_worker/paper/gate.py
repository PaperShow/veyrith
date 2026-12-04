"""Promotion gate: Strategy Lab run -> paper deployment (docs/milestone-4 §7).

All checks must pass. The result is stored on the deployment either way, so the app can show the
checklist. On a pass, the strategy, costs, universe and risk limits are frozen into the deployment.
"""
from __future__ import annotations

import copy
from datetime import datetime
from typing import Any, Dict, List, Optional

from ..backtest import rules, runner
from ..backtest.costs import CostModel
from ..backtest.engine import MarketData
from ..risk import baseline as bl
from ..risk.profile import ProfileError, RiskProfile
from .cycle import first_session_after

WF_MIN_PASS_RATE = 0.60
MIN_TRADES = 100
MIN_OOS_TRADES = 30
STRESS_SLIPPAGE_MULT = 2.0


def _check(key: str, label: str, ok: bool, value: Any, required: str, detail: str = "") -> Dict[str, Any]:
    return {"key": key, "label": label, "ok": bool(ok), "value": value, "required": required, "detail": detail}


def static_checks(run: Dict[str, Any], profile: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The checks that need no computation (the app shows the same list before you request)."""
    res = run.get("results") or {}
    wf = (res.get("walk_forward") or {})
    s = wf.get("summary") or {}
    windows, passed = s.get("windows") or 0, s.get("passed") or 0
    rate = passed / windows if windows else 0.0
    trades = (res.get("metrics") or {}).get("trades") or 0
    oos = sum(w.get("test_trades") or 0 for w in wf.get("windows") or [])
    out = [
        _check("walk_forward", "Walk-forward pass rate", windows > 0 and rate >= WF_MIN_PASS_RATE,
               f"{passed}/{windows}" if windows else "not run", f"≥ {WF_MIN_PASS_RATE:.0%} of windows",
               "" if windows else "Run the backtest with walk-forward validation on"),
        _check("trades", "Trades in the full backtest", trades >= MIN_TRADES, trades, f"≥ {MIN_TRADES}"),
        _check("oos_trades", "Out-of-sample trades", oos >= MIN_OOS_TRADES, oos, f"≥ {MIN_OOS_TRADES}"),
        _check("critique", "Analyst critique reviewed", bool(run.get("critique_reviewed_at")),
               "reviewed" if run.get("critique_reviewed_at") else "not yet", "marked reviewed by you"),
    ]
    prof_ok, prof_detail = profile is not None, ""
    if profile is not None:
        try:
            RiskProfile.from_dict(profile.get("limits"))
        except ProfileError as e:
            prof_ok, prof_detail = False, str(e)
    out.append(_check("risk_profile", "Risk profile chosen", prof_ok,
                      profile.get("name") if profile else "none", "a valid profile", prof_detail))
    return out


def stress_check(run: Dict[str, Any], data: MarketData) -> Dict[str, Any]:
    settings = copy.deepcopy(run.get("settings") or {})
    costs = CostModel.from_dict(settings.get("costs")).to_dict()
    costs["slippage_bps"] = costs["slippage_bps"] * STRESS_SLIPPAGE_MULT
    settings["costs"] = costs
    settings["walk_forward"] = {"enabled": False}
    try:
        res = runner.run(run["definition"], settings, data)
    except rules.RuleError as e:
        return _check("stress", "Profitable with double slippage", False, None, "CAGR > 0", str(e))
    cagr = res["metrics"].get("cagr_pct")
    return _check("stress", "Profitable with double slippage", cagr is not None and cagr > 0,
                  f"{cagr}% CAGR at {costs['slippage_bps']:g} bps" if cagr is not None else "n/a", "CAGR > 0")


def evaluate(run: Dict[str, Any], profile: Optional[Dict[str, Any]], data: MarketData,
             now: datetime) -> Dict[str, Any]:
    """Returns {"passed", "checks", "evaluated_at"} and, on a pass, the frozen deployment fields."""
    checks = static_checks(run, profile)
    if run.get("status") != "done" or not run.get("results"):
        checks.insert(0, _check("run", "Finished backtest", False, run.get("status"), "done"))
    else:
        checks.append(stress_check(run, data))
    passed = all(c["ok"] for c in checks)
    out: Dict[str, Any] = {"passed": passed,
                           "gate": {"passed": passed, "checks": checks, "evaluated_at": now.isoformat(),
                                    "thresholds": {"wf_min_pass_rate": WF_MIN_PASS_RATE, "min_trades": MIN_TRADES,
                                                   "min_oos_trades": MIN_OOS_TRADES,
                                                   "stress_slippage_mult": STRESS_SLIPPAGE_MULT}}}
    if not passed:
        return out
    res = run["results"]
    defn = run["definition"]
    warnings = []
    if rules.uses(defn, rules.NEWS_OPERANDS):
        warnings.append("Uses news conditions: news history is short, so the backtest says little about them.")
    out["frozen"] = {
        "strategy_name": run.get("strategy_name"),
        "definition": defn,
        "costs": CostModel.from_dict((run.get("settings") or {}).get("costs")).to_dict(),
        "universe": res.get("universe") or [],
        "limits": RiskProfile.from_dict(profile.get("limits")).to_dict(),
        "baseline": {**bl.build(res, RiskProfile.from_dict(profile.get("limits")).failure_window), "warnings": warnings,
                     "run_capital": (res.get("settings") or {}).get("capital")},
        "first_session": first_session_after(now).isoformat(),
        "activated_at": now.isoformat(),
    }
    return out
