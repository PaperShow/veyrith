"""M3 operands: days to/since events and news aggregates, with look-ahead guards."""
import math

import numpy as np
import pandas as pd
import pytest

from veyrith_worker.backtest import rules

IDX = pd.bdate_range("2024-01-01", periods=30)


def frame():
    return pd.DataFrame({"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "volume": 1000}, index=IDX)


def test_days_to_and_since_results():
    ev = rules.Evaluator(frame(), {"results": [IDX[5], IDX[25]]})
    to = ev.operand({"ind": "days_to_results"})
    since = ev.operand({"ind": "days_since_results"})
    assert since.iloc[4] == rules.FAR and since.iloc[5] == 0 and since.iloc[8] == 3
    assert to.iloc[5] == 0 and to.iloc[3] == 2
    # More than MAX_DAYS_TO_RESULTS sessions ahead reads as "far" (look-ahead guard)
    assert to.iloc[6] == rules.FAR and to.iloc[20] == 5


def test_avoid_entries_just_before_results():
    ev = rules.Evaluator(frame(), {"results": [IDX[10]]})
    ok = ev.condition({"left": {"ind": "days_to_results"}, "op": ">", "right": {"value": 3}})
    blocked = list(np.flatnonzero(~ok.to_numpy()))
    assert blocked == [7, 8, 9, 10]          # only the 3 sessions before + results session itself


def test_news_operands_unknown_before_collection():
    news = pd.DataFrame({"score_sum": [0.9, -0.6], "scored": [1, 1], "count": [3, 2]}, index=[IDX[20], IDX[21]])
    ev = rules.Evaluator(frame(), {"news": news, "news_start": IDX[19]})
    cnt = ev.operand({"ind": "news_count", "period": 2})
    sent = ev.operand({"ind": "sentiment", "period": 2})
    assert math.isnan(cnt.iloc[10])                     # before collection: unknown, not zero
    assert cnt.iloc[20] == 3 and cnt.iloc[21] == 5 and cnt.iloc[23] == 0
    assert sent.iloc[21] == pytest.approx(0.15)         # (0.9 − 0.6) / 2 scored items
    assert math.isnan(sent.iloc[23])                    # no scored items in window
    # A news rule cannot fire before collection began
    fires = ev.condition({"left": {"ind": "news_count", "period": 2}, "op": ">=", "right": {"value": 0}})
    assert not fires.iloc[:20].any()


def test_uses_detects_operands():
    d = {"entry": {"all": [{"left": {"ind": "sentiment", "period": 5}, "op": ">", "right": {"value": 0}}]}}
    assert rules.uses(d, rules.NEWS_OPERANDS) and not rules.uses(d, rules.EVENT_OPERANDS)
