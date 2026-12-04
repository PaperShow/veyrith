"""Risk engine: one test per check in docs/milestone-4-risk-and-paper-trading.md §4."""
from datetime import datetime

import numpy as np
import pandas as pd
import pytest

from veyrith_worker.backtest import rules
from veyrith_worker.backtest.costs import CostModel
from veyrith_worker.backtest.engine import Book, Engine, MarketData, Position, prepare
from veyrith_worker.paper.cycle import IST, expected_latest_session, first_session_after
from veyrith_worker.risk.baseline import build as build_baseline, expectancy_floor
from veyrith_worker.risk.engine import MarketView, RiskGate, adv20
from veyrith_worker.risk.profile import ProfileError, RiskProfile

DATES = pd.bdate_range("2024-01-01", periods=30)
SYMS = ["AAA", "BBB", "CCC", "DDD"]
SECTORS = {"AAA": "Banks", "BBB": "Banks", "CCC": "IT", "DDD": "Energy"}
T = 25   # decision session used by most tests


def market(price=100.0, volume=1_000_000, jump=None):
    frames = {}
    for s in SYMS:
        c = np.full(len(DATES), price)
        if jump and s in jump:
            c[T] = price * (1 + jump[s])
        df = pd.DataFrame({"open": c, "high": c + 1, "low": c - 1, "close": c, "volume": volume}, index=DATES)
        frames[s] = df
    return MarketData(frames, pd.Series(100.0, index=DATES))


def strategy(**sizing):
    d = {
        "entry": {"all": [{"left": {"ind": "close"}, "op": ">", "right": {"value": 1}}]},
        "exit": None,
        "stop": {"type": "pct", "value": 5},
        "target": None,
        "time_stop": None,
        "sizing": {"risk_pct": 1.0, "max_positions": 8, "max_position_pct": 20, **sizing},
    }
    rules.validate(d)
    return d


def setup(profile=None, data=None, defn=None, equity=1_000_000.0, **gate_kw):
    data = data or market()
    defn = defn or strategy()
    p = prepare(data, defn)
    eng = Engine(p, defn, CostModel().zero())
    mkt = MarketView(p.symbols, [SECTORS[s] for s in p.symbols], p.C, adv20(data.frames, data.calendar, p.symbols))
    book = Book.new(equity, len(p.symbols))
    book.last_close[:] = p.C[T]
    gate = RiskGate(profile or RiskProfile(), eng, mkt, "dep1", **gate_kw)
    return gate, book, p


def hold(book, p, sym, qty, price=100.0):
    j = p.symbols.index(sym)
    book.positions[j] = Position(j, qty, price, 0, price * 0.95, None, price * 0.05, 0.0)
    book.cash -= qty * price
    book.invested += qty * price


def decisions(gate, book, syms):
    js = [gate.mkt.symbols.index(s) for s in syms]
    approved = gate(T, js, book)
    buys = [d for d in gate.decisions if d.side == "buy"]
    return approved, {d.symbol: d for d in buys}


# ------------------------------------------------------------------ per-order checks

def test_all_checks_pass_without_cap():
    gate, book, _ = setup()
    approved, d = decisions(gate, book, ["AAA"])
    # 1% risk / 5% stop = 20% position = ₹2,00,000 at ₹100 -> 2,000 shares, inside every limit
    assert d["AAA"].status == "approved" and d["AAA"].qty == 2000
    assert approved == [(0, None)]          # no cap: the fill sizes exactly like the backtest
    assert {c["check"] for c in d["AAA"].checks} >= {"permissions", "duplicate", "price", "daily_loss",
                                                     "max_positions", "risk_per_trade", "position_size",
                                                     "liquidity", "sector", "gross_exposure"}


def test_risk_per_trade_resizes():
    gate, book, _ = setup(RiskProfile(risk_per_trade_pct=0.5))
    approved, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "approved" and d["AAA"].qty == 1000 and d["AAA"].max_qty == 1000
    assert approved == [(0, 1000)]
    assert "risk per trade" in d["AAA"].reason


def test_position_size_resizes():
    gate, book, _ = setup(RiskProfile(max_position_pct=10), defn=strategy(max_position_pct=50))
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].qty == 1000 and d["AAA"].max_qty == 1000


def test_max_open_positions_rejects():
    gate, book, p = setup(RiskProfile(max_open_positions=2))
    hold(book, p, "CCC", 100)
    _, d = decisions(gate, book, ["AAA", "BBB"])
    assert d["AAA"].status == "approved"
    assert d["BBB"].status == "rejected" and "limit is 2" in d["BBB"].reason


def test_positions_leaving_at_next_open_free_a_slot():
    gate, book, p = setup(RiskProfile(max_open_positions=1))
    hold(book, p, "CCC", 100)
    book.pending_exits[p.symbols.index("CCC")] = "rule"
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "approved"


def test_sector_concentration_rejects():
    gate, book, _ = setup(RiskProfile(max_sector_pct=35))
    _, d = decisions(gate, book, ["AAA", "BBB", "CCC"])
    # Each is 20% of equity: AAA puts Banks at 20%, BBB would make it 40% > 35%
    assert d["AAA"].status == "approved"
    assert d["BBB"].status == "rejected" and d["BBB"].checks[-1]["check"] == "sector"
    assert d["CCC"].status == "approved"


def test_gross_exposure_resizes_then_rejects():
    gate, book, p = setup(RiskProfile(max_gross_pct=50))
    hold(book, p, "DDD", 3500)     # 35% invested -> 15% room = 1,500 shares
    _, d = decisions(gate, book, ["CCC", "AAA"])
    assert d["CCC"].status == "approved" and d["CCC"].max_qty == 1500
    assert d["AAA"].status == "rejected" and "No room under the 50% gross exposure limit" in d["AAA"].reason


def test_gross_exposure_at_100_is_left_to_the_cash_check():
    gate, book, p = setup()
    hold(book, p, "DDD", 9000)     # 90% invested; the fill will shrink to cash, as in the backtest
    _, d = decisions(gate, book, ["CCC"])
    assert d["CCC"].status == "approved" and d["CCC"].max_qty is None


def test_liquidity_resizes_and_rejects_without_volume():
    # ADV = ₹100 × 10,000 = ₹10 lakh; 1% = ₹10,000 = 100 shares
    gate, book, _ = setup(data=market(volume=10_000))
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "approved" and d["AAA"].max_qty == 100
    gate, book, _ = setup(data=market(volume=0))
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "rejected" and d["AAA"].reason == "No 20-day volume history"


def test_price_sanity_rejects_circuit_sized_move():
    gate, book, _ = setup(data=market(jump={"AAA": 0.30}))
    _, d = decisions(gate, book, ["AAA", "BBB"])
    assert d["AAA"].status == "rejected" and "possible bad tick" in d["AAA"].reason
    assert d["BBB"].status == "approved"


def test_duplicates_rejected_by_idempotency_key():
    gate, book, _ = setup(existing_keys={"dep1|AAA|buy|" + DATES[T].date().isoformat()})
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "rejected" and "already exists" in d["AAA"].reason
    # and within one batch
    gate, book, _ = setup()
    j = gate.mkt.symbols.index("BBB")
    gate(T, [j, j], book)
    st = [x.status for x in gate.decisions if x.symbol == "BBB"]
    assert st == ["approved", "rejected"]


def test_permissions_global_kill_switch_and_paused_status():
    gate, book, p = setup(halted=True, halt_reason="manual check")
    hold(book, p, "CCC", 100)
    book.pending_exits[p.symbols.index("CCC")] = "rule"
    approved, d = decisions(gate, book, ["AAA"])
    assert approved == [] and "Global kill switch is on: manual check" == d["AAA"].reason
    exits = [x for x in gate.decisions if x.side == "sell"]
    assert exits and exits[0].status == "approved"        # exits still go through
    gate, book, _ = setup(status="paused")
    _, d = decisions(gate, book, ["AAA"])
    assert d["AAA"].status == "rejected" and d["AAA"].reason == "Deployment is paused"


# ------------------------------------------------------------------ deployment monitors

def test_daily_loss_blocks_entries_for_the_session():
    gate, book, _ = setup()
    book.prior_equity, book.prev_equity, book.peak = 1_000_000, 975_000, 1_000_000
    approved, d = decisions(gate, book, ["AAA"])
    assert approved == [] and "Daily loss limit" in d["AAA"].reason
    assert [e.kind for e in gate.events] == ["daily_loss_block"]
    assert gate.status == "active"                        # a block, not a pause


def test_drawdown_kill_pauses_and_alerts():
    gate, book, _ = setup()
    book.prior_equity, book.prev_equity, book.peak = 845_000, 840_000, 1_000_000   # −16% from peak
    approved, d = decisions(gate, book, ["AAA"])
    assert approved == [] and d["AAA"].reason == "Deployment is paused"
    assert gate.status == "paused" and gate.status_change[0] == "paused"
    assert [(e.kind, e.severity) for e in gate.events] == [("drawdown_kill", "alert")]


def test_strategy_failure_on_drawdown_beyond_backtest():
    gate, book, _ = setup(baseline={"max_drawdown_pct": -8.0})
    book.prior_equity, book.prev_equity, book.peak = 880_000, 879_000, 1_000_000   # −12.1% < 1.5 × −8%
    decisions(gate, book, ["AAA"])
    assert gate.status == "paused" and gate.events[0].kind == "strategy_failure"


def test_strategy_failure_on_low_expectancy():
    gate, book, _ = setup(baseline={"expectancy_floor_r": -0.2}, recent_r=[-1.0] * 30)
    decisions(gate, book, ["AAA"])
    assert gate.status == "paused" and "last 30 trades is -1.00R" in gate.events[0].message
    # fewer than 30 trades: no verdict yet
    gate, book, _ = setup(baseline={"expectancy_floor_r": -0.2}, recent_r=[-1.0] * 29)
    decisions(gate, book, ["AAA"])
    assert gate.status == "active"


def test_pause_is_reported_once():
    gate, book, _ = setup()
    book.prior_equity, book.prev_equity, book.peak = 840_000, 840_000, 1_000_000
    gate(T, [], book)
    gate.events.clear()
    gate(T + 1, [], book)
    assert gate.events == []


# ------------------------------------------------------------------ calendar, profile, baseline

def test_first_session_is_after_activation():
    assert first_session_after(datetime(2026, 12, 4, 10, 0, tzinfo=IST)).isoformat() == "2026-12-04"  # Fri morning
    assert first_session_after(datetime(2026, 12, 4, 16, 0, tzinfo=IST)).isoformat() == "2026-12-07"  # Fri evening -> Mon
    assert first_session_after(datetime(2026, 12, 5, 12, 0, tzinfo=IST)).isoformat() == "2026-12-07"  # Saturday


def test_expected_latest_session():
    assert expected_latest_session(datetime(2026, 12, 4, 12, 0, tzinfo=IST)).isoformat() == "2026-12-03"
    assert expected_latest_session(datetime(2026, 12, 4, 18, 0, tzinfo=IST)).isoformat() == "2026-12-04"
    assert expected_latest_session(datetime(2026, 12, 6, 18, 0, tzinfo=IST)).isoformat() == "2026-12-04"


def test_profile_validation():
    assert RiskProfile.from_dict({"max_open_positions": 5}).max_open_positions == 5
    with pytest.raises(ProfileError):
        RiskProfile.from_dict({"max_gross_pct": 150})       # no leverage
    with pytest.raises(ProfileError):
        RiskProfile.from_dict({"risk_per_trade_pct": "1"})


def test_expectancy_floor_is_deterministic_and_below_mean():
    rs = list(np.linspace(-1, 2, 200))
    a, b = expectancy_floor(rs), expectancy_floor(rs)
    assert a == b and a < np.mean(rs)
    assert expectancy_floor(rs[:10]) is None
    base = build_baseline({"metrics": {"max_drawdown_pct": -20, "trades": 200}, "period": {"start": "2016-01-01", "end": "2026-01-01"},
                           "trades": [{"r": r} for r in rs], "equity": {"equity": [100, 101, 102, 101, 103]}})
    assert base["expectancy_floor_r"] == a and base["cone_source"] == "full_backtest" and base["daily_sigma"] > 0
