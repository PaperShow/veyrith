"""Engine semantics on synthetic data where the right answer is known by hand."""
import math

import numpy as np
import pandas as pd
import pytest

from veyrith_worker.backtest import rules
from veyrith_worker.backtest.costs import CostModel
from veyrith_worker.backtest.engine import MarketData, prepare, simulate
from veyrith_worker.backtest.metrics import equity_metrics

DATES = pd.bdate_range("2024-01-01", periods=40)
NO_COSTS = CostModel().zero()


def market(rows):
    """rows: list of (open, high, low, close) for one stock 'AAA'."""
    df = pd.DataFrame(rows, columns=["open", "high", "low", "close"], index=DATES[: len(rows)])
    df["volume"] = 1000
    bench = pd.Series(100.0, index=DATES[: len(rows)])
    return MarketData({"AAA": df}, bench)


def flat(n, price=100.0):
    return [(price, price + 1, price - 1, price)] * n


def strategy(**kw):
    d = {
        # Entry when close > 105 (a level we control in each test)
        "entry": {"all": [{"left": {"ind": "close"}, "op": ">", "right": {"value": 105}}]},
        "exit": None,
        "stop": {"type": "pct", "value": 10},
        "target": None,
        "time_stop": None,
        "sizing": {"risk_pct": 1.0, "max_positions": 1, "max_position_pct": 50},
    }
    d.update(kw)
    rules.validate(d)
    return d


def run(rows, defn, costs=NO_COSTS, capital=100_000):
    data = market(rows)
    p = prepare(data, defn)
    return simulate(p, defn, costs, capital, 1, len(rows) - 1)


def test_entry_fills_at_next_open_not_signal_close():
    rows = flat(5) + [(100, 107, 99, 106)] + [(110, 111, 109, 110)] + flat(5, 110)
    r = run(rows, strategy())
    t = r.trades[0]
    assert t["entry_date"] == DATES[6].date().isoformat()  # day after the signal close
    assert t["entry_price"] == 110.0                       # that day's open, not 106


def test_signal_on_last_bar_is_not_traded():
    rows = flat(10) + [(100, 107, 99, 106)]
    r = run(rows, strategy())
    assert r.trades == []


def test_gap_through_stop_fills_at_open():
    # Enter at 110 with a 10% stop at 99; next day gaps down to open 90.
    rows = flat(5) + [(100, 107, 99, 106), (110, 111, 109, 110), (90, 92, 88, 91)] + flat(3, 91)
    t = run(rows, strategy()).trades[0]
    assert t["reason"] == "stop"
    assert t["exit_price"] == 90.0          # the open, worse than the 99 stop


def test_intraday_stop_fills_at_stop_price():
    rows = flat(5) + [(100, 107, 99, 106), (110, 111, 109, 110), (105, 106, 95, 100)] + flat(3, 100)
    t = run(rows, strategy()).trades[0]
    assert t["reason"] == "stop"
    assert t["exit_price"] == pytest.approx(99.0)


def test_stop_assumed_before_target_when_both_in_range():
    # Entry 110, stop 99, target +10% = 121; next day's range 95–125 touches both.
    d = strategy(target={"type": "pct", "value": 10})
    rows = flat(5) + [(100, 107, 99, 106), (110, 111, 109, 110), (110, 125, 95, 110)] + flat(3, 110)
    t = run(rows, d).trades[0]
    assert t["reason"] == "stop"


def test_rule_exit_fills_next_open_and_time_stop():
    d = strategy(exit={"any": [{"left": {"ind": "close"}, "op": "<", "right": {"value": 108}}]})
    rows = flat(5) + [(100, 107, 99, 106), (110, 111, 109, 110), (110, 111, 106, 107), (104, 105, 103, 104)] + flat(3, 104)
    t = run(rows, d).trades[0]
    assert (t["reason"], t["exit_price"], t["exit_date"]) == ("rule", 104.0, DATES[8].date().isoformat())

    d2 = strategy(time_stop=3)
    t2 = run(flat(5) + [(100, 107, 99, 106)] + flat(10, 110), d2).trades[0]
    assert t2["reason"] == "time" and t2["hold"] == 4  # decided after 3 sessions, filled next open


def test_risk_based_sizing_and_cap():
    # Equity 1,00,000, risk 1% = 1,000; stop 10% of 110 = 11/share -> 90 shares;
    # cap 50% of equity / 110 = 454 shares, so risk sizing wins.
    rows = flat(5) + [(100, 107, 99, 106)] + flat(5, 110)
    assert run(rows, strategy()).trades[0]["qty"] == 90


def test_no_lookahead_future_data_does_not_change_past_trades():
    base = flat(5) + [(100, 107, 99, 106), (110, 111, 109, 110)] + flat(10, 110)
    changed = base[:12] + flat(6, 300)
    a, b = run(base, strategy()), run(changed, strategy())
    assert a.trades[0]["entry_date"] == b.trades[0]["entry_date"]
    assert a.trades[0]["entry_price"] == b.trades[0]["entry_price"]


def test_cost_model_matches_hand_calculation():
    c = CostModel()
    buy = c.buy(100_000)
    assert buy["stt"] == pytest.approx(100.0)
    assert buy["stamp"] == pytest.approx(15.0)
    assert buy["exchange"] == pytest.approx(2.97)
    assert buy["sebi"] == pytest.approx(0.10)
    assert buy["gst"] == pytest.approx(0.18 * (2.97 + 0.10))
    sell = c.sell(100_000)
    assert "stamp" not in sell and sell["dp"] == pytest.approx(15.93)
    capped = CostModel(brokerage_pct=0.03, brokerage_cap=20).buy(1_000_000)
    assert capped["brokerage"] == 20


def test_costs_reduce_pnl_by_exact_amount():
    rows = flat(5) + [(100, 107, 99, 106)] + [(110, 111, 109, 110)] * 3 + [(120, 121, 119, 120)] * 3
    d = strategy(time_stop=2)
    costs = CostModel(slippage_bps=0)
    t = run(rows, d, costs).trades[0]
    gross = t["qty"] * (t["exit_price"] - t["entry_price"])
    assert t["pnl"] == pytest.approx(gross - t["costs"], abs=0.02)
    assert t["costs"] > 0


def test_metrics_on_known_curve():
    idx = pd.date_range("2020-01-01", "2021-01-01", freq="D")
    eq = pd.Series(np.linspace(100, 200, len(idx)), index=idx)
    m = equity_metrics(eq)
    assert m["total_return_pct"] == pytest.approx(100.0)
    assert m["cagr_pct"] == pytest.approx(100.0, abs=0.5)
    assert m["max_drawdown_pct"] == 0

    dd = pd.Series([100, 120, 90, 130], index=pd.date_range("2020-01-01", periods=4))
    assert equity_metrics(dd)["max_drawdown_pct"] == pytest.approx(-25.0)


def test_crosses_and_for_conditions():
    df = pd.DataFrame({"close": [1, 2, 3, 2, 3, 4, 5.0]}, index=DATES[:7])
    for c in ("open", "high", "low"):
        df[c] = df["close"]
    df["volume"] = 1
    ev = rules.Evaluator(df)
    up = ev.condition({"left": {"ind": "close"}, "op": "crosses_above", "right": {"value": 2.5}})
    assert list(up) == [False, False, True, False, True, False, False]
    held = ev.condition({"left": {"ind": "close"}, "op": ">", "right": {"value": 2.5}, "for": 2})
    assert list(held) == [False, False, False, False, False, True, True]
    brk = ev.operand({"ind": "highest", "period": 2})
    assert math.isnan(brk.iloc[1]) and brk.iloc[2] == 2  # excludes today's bar


def test_validation_messages():
    with pytest.raises(rules.RuleError, match="Entry"):
        rules.validate({"entry": {"all": []}, "stop": {"type": "pct", "value": 5}})
    with pytest.raises(rules.RuleError, match="exit"):
        rules.validate({"entry": {"all": [{"left": {"ind": "close"}, "op": ">", "right": 1}]}})
