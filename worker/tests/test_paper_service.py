"""PaperService orchestration against an in-memory stand-in for the Supabase client:
gate evaluation, the daily cycle's commits, idempotent re-runs, summaries and the kill switch.
Also checks that every payload field matches a column the SQL commit function reads."""
import re
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from veyrith_worker.backtest import runner
from veyrith_worker.paper import cycle
from veyrith_worker.paper.service import PaperService, to_db_payload

from test_paper import STRATEGY, SYMS, random_market, truncate

MIGRATION = Path(__file__).resolve().parents[2] / "supabase" / "migrations" / "20261204000000_risk_and_paper.sql"


class Q:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.op, self.payload, self._single = db, table, [], "select", None, False

    def select(self, *_):
        return self

    def eq(self, k, v):
        self.filters.append(lambda r: r.get(k) == v)
        return self

    def in_(self, k, vs):
        self.filters.append(lambda r: r.get(k) in vs)
        return self

    def is_(self, k, v):
        self.filters.append(lambda r: r.get(k) is None)
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_):
        return self

    def single(self):
        self._single = True
        return self

    def insert(self, row):
        self.op, self.payload = "insert", row
        return self

    def update(self, row):
        self.op, self.payload = "update", row
        return self

    def upsert(self, row, on_conflict=""):
        self.op, self.payload, self.keys = "upsert", row, on_conflict.split(",")
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table, [])
        match = [r for r in rows if all(f(r) for f in self.filters)]
        if self.op == "insert":
            rows.append(dict(self.payload, id=len(rows) + 1))
            return R([self.payload])
        if self.op == "update":
            for r in match:
                r.update(self.payload)
            return R(match)
        if self.op == "upsert":
            hit = [r for r in rows if all(r.get(k) == self.payload.get(k) for k in self.keys)]
            if hit:
                hit[0].update(self.payload)
            else:
                rows.append(dict(self.payload))
            return R([self.payload])
        return R(match[0] if self._single else match)


class R:
    def __init__(self, data):
        self.data = data


class FakeDB:
    def __init__(self):
        self.tables = {}
        self.commits = []

    def table(self, name):
        return Q(self, name)

    def rpc(self, name, params):
        assert name == "paper_commit"
        p = params["p"]
        d = [x for x in self.tables["deployments"] if x["id"] == p["deployment_id"]][0]
        assert d.get("last_session") == p["expected_last_session"], "stale commit"
        h = [x for x in self.tables.get("system_state", []) if x["owner"] == d["owner"]]
        assert d["status"] == p["status_used"] and bool(h and h[0]["halted"]) == p["halted_used"], "status changed"
        self.commits.append(p)
        d["last_session"], d["state"] = p["session"], p["state"]
        if p["status_change"] and d["status"] == "active":
            d["status"] = p["status_change"]["status"]
        return Q(self, "_rpc")


def finished_run(data):
    res = runner.run(STRATEGY, {"start": "2023-01-02", "walk_forward": {"enabled": False}}, data)
    # A walk-forward summary that passes the gate (the synthetic history is too short for real windows)
    res["walk_forward"] = {"summary": {"windows": 5, "passed": 4}, "windows": [{"test_trades": 40}], "oos": None}
    res["metrics"]["trades"] = max(res["metrics"]["trades"], 120)
    return {"id": "run1", "owner": "u1", "status": "done", "strategy_name": "Synthetic", "definition": STRATEGY,
            "settings": {"start": "2023-01-02"}, "results": res, "critique_reviewed_at": "2026-12-01T00:00:00Z"}


def market():
    return random_market(drift=0.003)     # a strategy that survives the double-slippage stress test


def setup(reviewed=True, profile=True):
    data = market()
    db = FakeDB()
    run = finished_run(data)
    if not reviewed:
        run["critique_reviewed_at"] = None
    db.tables["backtest_runs"] = [run]
    db.tables["risk_profiles"] = [{"id": "p1", "owner": "u1", "name": "Default", "limits": {}}] if profile else []
    db.tables["deployments"] = [{"id": "d1", "owner": "u1", "name": "Synthetic paper", "status": "pending",
                                 "source_run_id": "run1", "risk_profile_id": "p1" if profile else None, "capital": 1_000_000}]
    holder = {"data": data}
    svc = PaperService(db, lambda refresh: holder["data"])
    svc._sectors = {s: ("Banks", "IT", "Energy")[i % 3] for i, s in enumerate(SYMS)}
    return svc, db, holder


def at(ts):  # IST evening of a given date, after the bars settle
    return pd.Timestamp(ts).tz_localize("Asia/Kolkata").replace(hour=18).to_pydatetime().astimezone(timezone.utc)


def test_gate_rejects_without_review_and_profile():
    svc, db, holder = setup(reviewed=False, profile=False)
    svc.evaluate_pending(at(holder["data"].calendar[200]))
    d = db.tables["deployments"][0]
    assert d["status"] == "rejected"
    failed = {c["key"] for c in d["gate"]["checks"] if not c["ok"]}
    assert {"critique", "risk_profile"} <= failed and "definition" not in d


def test_gate_passes_then_cycle_runs_commits_and_is_idempotent():
    svc, db, holder = setup()
    cal = holder["data"].calendar
    activated = at(cal[200])
    holder["data"] = truncate(holder["data"], cal[200])
    svc.evaluate_pending(activated)
    d = db.tables["deployments"][0]
    assert d["status"] == "active", d.get("status_reason")
    assert d["first_session"] == cal[201].date().isoformat()          # after the activation close
    assert d["baseline"]["max_drawdown_pct"] is not None and d["limits"]["max_open_positions"] == 8

    # Three sessions arrive; the cycle catches up in order with one commit per session.
    holder["data"] = truncate(market(), cal[203])
    svc._data = None
    rep = svc.run_cycle(at(cal[203]))
    assert rep["sessions"] == 3 and not rep["errors"]
    assert [c["session"] for c in db.commits] == [x.date().isoformat() for x in cal[201:204]]
    assert db.commits[0]["expected_last_session"] is None and db.commits[1]["expected_last_session"] == db.commits[0]["session"]
    assert db.tables["paper_summaries"][0]["summary"].startswith("Synthetic paper: equity")
    # Running again for the same day does nothing.
    assert svc.run_cycle(at(cal[203]))["sessions"] == 0 and len(db.commits) == 3


def test_kill_switch_reaches_the_cycle():
    svc, db, holder = setup()
    cal = holder["data"].calendar
    full = holder["data"]
    holder["data"] = truncate(full, cal[200])
    svc.evaluate_pending(at(cal[200]))
    svc.set_halt("u1", True, "testing")
    holder["data"] = truncate(full, cal[260])
    svc._data = None
    svc.run_cycle(at(cal[260]))
    assert all(c["halted_used"] for c in db.commits)
    buys = [o for c in db.commits for o in c["orders"] if o["side"] == "buy"]
    assert buys and all(o["status"] == "rejected" and o["reason"].startswith("Global kill switch is on") for o in buys)
    assert not [f for c in db.commits for f in c["fills"] if f["side"] == "buy"]
    assert any(e["kind"] == "kill_switch_on" for e in db.tables["risk_events"])


def test_stale_data_raises_one_alert():
    svc, db, holder = setup()
    cal = holder["data"].calendar
    holder["data"] = truncate(holder["data"], cal[200])
    svc.evaluate_pending(at(cal[200]))
    later = at(cal[206])                              # data still ends at cal[200]
    svc.run_cycle(later)
    svc.run_cycle(later)
    stale = [e for e in db.tables["risk_events"] if e["kind"] == "data_stale"]
    assert len(stale) == 1 and stale[0]["severity"] == "alert"


def _record_columns(sql: str, key: str):
    """Column names in `jsonb_to_recordset(p->'key') as x(col type, ...)`."""
    m = re.search(r"jsonb_to_record(?:set)?\(p->'" + key + r"'\) as \w+\(([^;]*?)\)(?=;|\s+on\s|\s+where\s)", sql, re.S)
    assert m, key
    return {c.strip().split()[0] for c in m.group(1).split(",")}


def test_payload_fields_match_the_sql_commit_function():
    data = random_market()
    cal = data.calendar
    dep = cycle.Deployment(id="dep", definition=STRATEGY, costs={}, capital=1e6, universe=SYMS, limits={},
                           baseline={}, first_session=cal[150].date().isoformat())
    outs = cycle.run(dep, cycle.Context(data, STRATEGY, SYMS, {}))
    sql = MIGRATION.read_text()
    seen = {k: set() for k in ("orders", "order_updates", "fills", "trades", "positions", "events")}
    daily = set()
    for o in outs:
        p = to_db_payload(o, "dep", None, "active", False)
        for k in seen:
            for row in p[k]:
                seen[k] |= set(row)
        daily |= set(p["daily"])
    for k, fields in seen.items():
        assert fields, k
        missing = _record_columns(sql, k) - fields
        assert not missing, f"{k}: SQL reads {missing} that the payload doesn't send"
    assert not (_record_columns(sql, "daily") - daily)
