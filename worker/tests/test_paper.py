"""Paper trading reproduces the backtest engine exactly (M4 build step 3).

The paper path sees data one day at a time, as it would live: each session it rebuilds the engine's
arrays from data up to that day, restores yesterday's state from JSON, runs one session and saves
the state again. The replay runs `simulate()` once over the whole period with the same risk gate.
Both must produce identical trades, positions and equity.
"""
import json

import numpy as np
import pandas as pd
import pytest

from veyrith_worker.backtest import rules
from veyrith_worker.backtest.costs import CostModel
from veyrith_worker.backtest.engine import MarketData, prepare, simulate
from veyrith_worker.paper import cycle
from veyrith_worker.risk.engine import RiskGate
from veyrith_worker.risk.profile import RiskProfile

N_DAYS, START = 320, 150
SYMS = ["S%02d" % i for i in range(10)]
SECTORS = {s: ("Banks", "IT", "Energy")[i % 3] for i, s in enumerate(SYMS)}


def random_market(seed=7, crash_from=None, drift=0.0006):
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range("2023-01-02", periods=N_DAYS)
    frames = {}
    for i, s in enumerate(SYMS):
        r = rng.normal(drift, 0.018, N_DAYS)
        if crash_from is not None:
            r[crash_from:crash_from + 12] = -0.03
        c = 100 * np.exp(np.cumsum(r))
        o = c * np.exp(rng.normal(0, 0.006, N_DAYS))
        h = np.maximum(o, c) * (1 + np.abs(rng.normal(0, 0.008, N_DAYS)))
        lo = np.minimum(o, c) * (1 - np.abs(rng.normal(0, 0.008, N_DAYS)))
        v = rng.integers(20_000, 400_000, N_DAYS)
        frames[s] = pd.DataFrame({"open": o, "high": h, "low": lo, "close": c, "volume": v}, index=dates)
    return MarketData(frames, pd.Series(np.linspace(100, 110, N_DAYS), index=dates))


STRATEGY = {
    "entry": {"all": [{"left": {"ind": "close"}, "op": "crosses_above", "right": {"ind": "sma", "period": 10}}]},
    "exit": {"any": [{"left": {"ind": "rsi", "period": 14}, "op": "crosses_above", "right": {"value": 68}}]},
    "stop": {"type": "atr", "mult": 2.0, "period": 14, "trail": True},
    "target": {"type": "r", "value": 3},
    "time_stop": 12,
    "sizing": {"risk_pct": 1.0, "max_positions": 5, "max_position_pct": 25},
    "rank": {"by": {"ind": "roc", "period": 20}, "order": "desc"},
}
rules.validate(STRATEGY)
COSTS = CostModel().to_dict()
CAPITAL = 1_000_000.0


def truncate(data, upto):
    return MarketData({s: f.loc[:upto] for s, f in data.frames.items()}, data.benchmark.loc[:upto])


def run_paper(data, limits, halt_from=None, baseline=None):
    """Day by day, with JSON round trips, as the worker does."""
    cal = data.calendar
    dep = cycle.Deployment(id="dep", definition=STRATEGY, costs=COSTS, capital=CAPITAL, universe=SYMS,
                           limits=limits, baseline=baseline or {}, first_session=cal[START].date().isoformat())
    outs = []
    for t in range(START, len(cal)):
        if halt_from is not None and t >= halt_from:
            dep.halted, dep.halt_reason = True, "test"
        ctx = cycle.Context(truncate(data, cal[t]), STRATEGY, SYMS, SECTORS)
        new = cycle.run(dep, ctx)
        assert [o.session for o in new] == [cal[t].date().isoformat()]
        o = new[0]
        dep.state = json.loads(json.dumps(o.state))           # what the database stores
        dep.last_session = o.session
        if o.status_change:
            dep.status = o.status_change["status"]
        outs.append(o)
    return outs, dep


def replay(data, limits, baseline=None, halt_from=None):
    p = prepare(data, STRATEGY)
    ctx = cycle.Context(data, STRATEGY, SYMS, SECTORS)
    from veyrith_worker.backtest.engine import Engine
    eng = Engine(p, STRATEGY, CostModel.from_dict(COSTS))
    gate = RiskGate(RiskProfile.from_dict(limits), eng, ctx.market, "dep", baseline or {})
    if halt_from is not None:
        inner = gate.__call__

        class Halting:
            def __call__(self, t, entries, book):
                gate.halted = t >= halt_from
                gate.halt_reason = "test"
                return inner(t, entries, book)
        g = Halting()
    else:
        g = gate
    res = simulate(p, STRATEGY, CostModel.from_dict(COSTS), CAPITAL, START, len(data.calendar) - 1,
                   gate=g, close_at_end=False)
    return res, gate


def paper_trades(outs):
    return [t for o in outs for t in o.trades]


def strip_hold(trades):
    return trades


@pytest.mark.parametrize("limits", [
    {},                                                                 # defaults
    {"max_open_positions": 3, "max_sector_pct": 30, "risk_per_trade_pct": 0.5, "liquidity_pct": 0.5},  # tight: rejects + resizes
])
def test_paper_reproduces_replay_exactly(limits):
    data = random_market()
    outs, dep = run_paper(data, limits)
    res, gate = replay(data, limits)
    assert len(res.trades) > 20
    assert paper_trades(outs) == res.trades
    assert [o.daily["equity"] for o in outs] == [round(float(x), 2) for x in res.equity]
    # Open positions at the end match too
    final_paper = {p["symbol"]: (p["qty"], p["avg_price"]) for p in outs[-1].positions}
    final_replay = {gate.mkt.symbols[j]: (pos.qty, round(pos.entry_price, 4)) for j, pos in res.book.positions.items()}
    assert final_paper == final_replay
    # Every risk decision matches one-to-one
    paper_orders = [(o["key"], o["status"], o["max_qty"]) for out in outs for o in out.orders if not o["key"].endswith(("|stop", "|target"))]
    replay_orders = [(d.key, d.status, d.max_qty) for d in gate_decisions(data, limits)]
    assert paper_orders == replay_orders


def gate_decisions(data, limits):
    """All decisions of a replay (the gate's per-session lists are cleared by the paper path only)."""
    res, gate = replay(data, limits)
    return gate.decisions


def test_tight_limits_actually_reject_and_resize():
    data = random_market()
    outs, _ = run_paper(data, {"max_open_positions": 3, "max_sector_pct": 30, "risk_per_trade_pct": 0.5, "liquidity_pct": 0.5})
    orders = [o for out in outs for o in out.orders if o["side"] == "buy"]
    assert any(o["status"] == "rejected" for o in orders)
    assert any(o["max_qty"] for o in orders)


def test_permissive_limits_equal_plain_backtest():
    """With limits that never bind, paper trading is the backtest, trade for trade."""
    loose = {"max_open_positions": 50, "max_sector_pct": 100, "max_gross_pct": 100, "risk_per_trade_pct": 5,
             "max_position_pct": 100, "liquidity_pct": 20, "daily_loss_pct": 20, "max_drawdown_pct": 60}
    data = random_market()
    outs, _ = run_paper(data, loose)
    p = prepare(data, STRATEGY)
    plain = simulate(p, STRATEGY, CostModel.from_dict(COSTS), CAPITAL, START, len(data.calendar) - 1, close_at_end=False)
    assert paper_trades(outs) == plain.trades


def test_fills_link_to_orders():
    data = random_market()
    outs, _ = run_paper(data, {})
    approved = {o["key"] for out in outs for o in out.orders if o["status"] in ("approved", "filled")}
    for out in outs:
        for f in out.fills:
            assert f["order_key"] in approved
        for u in out.order_updates:
            assert u["key"] in approved and u["status"] in ("filled", "cancelled")


def test_kill_switch_blocks_next_cycle_entries_but_stops_still_run():
    data = random_market()
    halt = START + 60
    outs, _ = run_paper(data, {}, halt_from=halt)
    cal = data.calendar
    after = [o for o in outs if o.session > cal[halt].date().isoformat()]
    buys_after = [f for o in after for f in o.fills if f["side"] == "buy"]
    sells_after = [f for o in after for f in o.fills if f["side"] == "sell"]
    assert buys_after == []
    assert sells_after                                  # existing positions still exit (stops, rules, time)
    decided_on_halt = [o for o in outs if o.session == cal[halt].date().isoformat()][0]
    assert all(o["status"] == "rejected" for o in decided_on_halt.orders if o["side"] == "buy")
    res, _ = replay(data, {}, halt_from=halt)
    assert paper_trades(outs) == res.trades


def test_simulated_breach_pauses_and_alerts():
    data = random_market(crash_from=200)
    outs, dep = run_paper(data, {"max_drawdown_pct": 8})
    changes = [o for o in outs if o.status_change]
    assert len(changes) == 1 and changes[0].status_change["status"] == "paused"
    alerts = [e for o in outs for e in o.events if e["severity"] == "alert"]
    assert alerts and alerts[0]["kind"] == "drawdown_kill"
    assert dep.status == "paused"
    i = outs.index(changes[0])
    assert not [f for o in outs[i + 1:] for f in o.fills if f["side"] == "buy"]


def test_broken_data_stops_the_cycle():
    data = random_market()
    cal = data.calendar
    for s in SYMS[:3]:
        data.frames[s] = data.frames[s].drop(cal[START + 5])
    dep = cycle.Deployment(id="dep", definition=STRATEGY, costs=COSTS, capital=CAPITAL, universe=SYMS,
                           limits={}, baseline={}, first_session=cal[START].date().isoformat())
    with pytest.raises(cycle.CycleError, match="3 of 10 stocks have no bar"):
        cycle.run(dep, cycle.Context(data, STRATEGY, SYMS, SECTORS))


def test_stopped_deployment_closes_everything_then_goes_quiet():
    data = random_market()
    cal = data.calendar
    outs, dep = run_paper(truncate(data, cal[START + 40]), {})
    assert outs[-1].positions
    dep.status = "stopped"
    ctx = cycle.Context(truncate(data, cal[START + 42]), STRATEGY, SYMS, SECTORS)
    more = cycle.run(dep, ctx)
    assert more[0].orders and all(o["side"] == "sell" for o in more[0].orders)
    assert more[1].positions == [] and {t["reason"] for t in more[1].trades} <= {"stopped", "stop", "target"}
    dep.state, dep.last_session = more[-1].state, more[-1].session
    assert cycle.run(dep, cycle.Context(data, STRATEGY, SYMS, SECTORS)) == []
