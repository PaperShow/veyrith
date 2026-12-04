"""Paper trading against Supabase: promotion gate for requested deployments, then the daily cycle.

Called by the backtest worker's loop (so one long-running process does both), or from the CLI:
  python -m veyrith_worker.paper cycle
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import smtplib
import traceback
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ..backtest.engine import MarketData
from ..universe import load_nifty50
from . import cycle, gate

log = logging.getLogger("veyrith.paper")
RUNNING = ("active", "paused", "stopped")
# Re-fetch market data at most this often while waiting for today's bars.
REFRESH_EVERY = timedelta(minutes=20)


def clean(o):
    """JSON-safe for jsonb: no NaN/inf, no numpy scalars."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, (float, np.floating)):
        f = float(o)
        return None if (f != f or f in (float("inf"), float("-inf"))) else f
    if isinstance(o, np.bool_):
        return bool(o)
    return o


def to_db_payload(out: cycle.SessionOutput, dep_id: str, expected_last: Optional[str],
                  status_used: str, halted_used: bool) -> Dict[str, Any]:
    """Rename fields to the column names paper_commit() expects."""
    p = out.payload(dep_id, expected_last)
    p["status_used"], p["halted_used"] = status_used, halted_used
    p["orders"] = [{**{k: v for k, v in o.items() if k not in ("key", "session")},
                    "order_key": o["key"], "session_date": o["session"]} for o in out.orders]
    p["order_updates"] = [{"order_key": u["key"], "status": u["status"], "fill_price": u["fill_price"],
                           "fill_qty": u["fill_qty"], "note": u["reason"]} for u in out.order_updates]
    p["trades"] = [{**{k: v for k, v in t.items() if k != "hold"}, "hold_days": t["hold"]} for t in out.trades]
    p["events"] = [{**{k: v for k, v in e.items() if k != "session"}, "session_date": e["session"]} for e in out.events]
    return clean(p)


def _money(x: Optional[float]) -> str:
    if x is None:
        return "—"
    return f"₹{x / 1e7:.2f} Cr" if abs(x) >= 1e7 else f"₹{x / 1e5:.2f} L"


def summarise(name: str, out: cycle.SessionOutput) -> Dict[str, Any]:
    d = out.daily
    buys = [o for o in out.orders if o["side"] == "buy"]
    approved = [o for o in buys if o["status"] == "approved"]
    rejected = [o for o in buys if o["status"] == "rejected"]
    alerts = [e for e in out.events if e["severity"] == "alert"]
    parts = [f"{name}: equity {_money(d.get('equity'))} ({d.get('day_pnl_pct', 0):+.2f}% day, drawdown {d.get('drawdown_pct', 0):.2f}%)",
             f"{len(out.fills)} fill{'s' if len(out.fills) != 1 else ''}",
             f"{len(out.trades)} closed",
             f"{len(approved)} entr{'ies' if len(approved) != 1 else 'y'} approved for the next open"]
    if rejected:
        parts.append(f"{len(rejected)} rejected")
    if alerts:
        parts.append("ALERT: " + "; ".join(e["message"] for e in alerts))
    return {"text": ", ".join(parts), "equity": d.get("equity"), "day_pnl": d.get("day_pnl"),
            "fills": len(out.fills), "closed": len(out.trades), "approved": len(approved),
            "rejected": len(rejected), "alerts": len(alerts)}


class PaperService:
    def __init__(self, db, load_data: Callable[[bool], MarketData]):
        self.db = db
        self.load_data = load_data
        self._data: Optional[MarketData] = None
        self._loaded_at: Optional[datetime] = None
        self._sectors: Optional[Dict[str, str]] = None

    # ------------------------------------------------------------------ data

    def sectors(self) -> Dict[str, str]:
        if self._sectors is None:
            self._sectors = {u["symbol"]: u["sector"] for u in load_nifty50(refresh=False)}
        return self._sectors

    def data(self, now: datetime, need: Optional[date] = None) -> MarketData:
        """Market data with bars up to `need` if they exist yet (re-fetches at most every 20 min)."""
        if self._data is None or self._loaded_at.date() != now.date():
            self._data, self._loaded_at = self.load_data(False), now
        last = self._data.calendar[-1].date()
        if need and last < need and (now - self._loaded_at) >= REFRESH_EVERY:
            log.info("paper: data ends %s, expected %s: refreshing", last, need)
            self._data, self._loaded_at = self.load_data(True), now
        return self._data

    # ------------------------------------------------------------------ promotion gate

    def evaluate_pending(self, now: datetime) -> int:
        rows = self.db.table("deployments").select("*").eq("status", "pending").order("created_at").execute().data
        for dep in rows:
            try:
                run = self.db.table("backtest_runs").select("*").eq("id", dep["source_run_id"]).single().execute().data
                profile = None
                if dep.get("risk_profile_id"):
                    pr = self.db.table("risk_profiles").select("*").eq("id", dep["risk_profile_id"]).execute().data
                    profile = pr[0] if pr and pr[0]["owner"] == dep["owner"] else None
                if run["owner"] != dep["owner"]:
                    raise RuntimeError("run belongs to another user")
                result = gate.evaluate(run, profile, self.data(now), now)
                fields: Dict[str, Any] = {"gate": result["gate"]}
                if result["passed"]:
                    fields.update(result["frozen"])
                    fields["status"] = "active"
                    fields["status_reason"] = f"Gate passed; first decision on the close of {result['frozen']['first_session']}"
                else:
                    failed = [c["label"] for c in result["gate"]["checks"] if not c["ok"]]
                    fields["status"] = "rejected"
                    fields["status_reason"] = "Gate not met: " + ", ".join(failed)
                self.db.table("deployments").update(clean(fields)).eq("id", dep["id"]).eq("status", "pending").execute()
                self._event(dep["owner"], dep["id"], None, "gate_" + ("passed" if result["passed"] else "failed"),
                            "info" if result["passed"] else "warn", fields["status_reason"],
                            {"checks": result["gate"]["checks"]})
                log.info("paper: deployment %s %s", dep["id"][:8], fields["status"])
            except Exception as e:
                log.error("paper: gate failed for %s: %s\n%s", dep["id"][:8], e, traceback.format_exc())
                self.db.table("deployments").update({"status": "rejected", "status_reason": f"Gate error: {e}"}) \
                    .eq("id", dep["id"]).eq("status", "pending").execute()
        return len(rows)

    # ------------------------------------------------------------------ daily cycle

    def due(self, now: datetime) -> List[Dict[str, Any]]:
        expected = cycle.expected_latest_session(now)
        rows = self.db.table("deployments").select("*").in_("status", list(RUNNING)).execute().data
        out = []
        for d in rows:
            if d["status"] == "stopped" and d.get("state") and not d["state"].get("positions") \
                    and not d["state"].get("pending_exits"):
                continue
            last = d.get("last_session")
            if d.get("first_session") and d["first_session"] <= expected.isoformat() and (not last or last < expected.isoformat()):
                out.append(d)
        return out

    def run_cycle(self, now: Optional[datetime] = None) -> Dict[str, Any]:
        now = now or datetime.now(timezone.utc)
        expected = cycle.expected_latest_session(now)
        deps = self.due(now)
        report: Dict[str, Any] = {"expected_session": expected.isoformat(), "deployments": len(deps), "sessions": 0, "errors": []}
        if not deps:
            return report
        data = self.data(now, need=expected)
        last = data.calendar[-1].date()
        report["data_last_session"] = last.isoformat()
        lag = int(np.busday_count(last, expected))
        if lag >= 2:
            # One missing weekday can be a holiday; two or more means the data is stale.
            for owner in {d["owner"] for d in deps}:
                self._event_once(owner, None, expected, "data_stale", "alert",
                                 f"Market data ends {last.isoformat()} but {expected.isoformat()} was expected: the daily cycle can't run until it updates.")

        halts = {r["owner"]: r for r in self.db.table("system_state").select("*").execute().data}
        contexts: Dict[str, cycle.Context] = {}
        summaries: Dict[Tuple[str, str], List[str]] = {}
        summary_data: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        for d in deps:
            try:
                key = hashlib.sha1(json.dumps([d["definition"], d["universe"]], sort_keys=True).encode()).hexdigest()
                if key not in contexts:
                    contexts[key] = cycle.Context(data, d["definition"], d["universe"], self.sectors())
                h = halts.get(d["owner"]) or {}
                dep = cycle.Deployment(
                    id=d["id"], definition=d["definition"], costs=d["costs"], capital=float(d["capital"]),
                    universe=d["universe"], limits=d["limits"], baseline=d["baseline"] or {},
                    first_session=d["first_session"], status=d["status"], halted=bool(h.get("halted")),
                    halt_reason=h.get("reason") or "", state=d.get("state"), last_session=d.get("last_session"))
                outs = cycle.run(dep, contexts[key])
                expected_last = dep.last_session
                for out in outs:
                    self.db.rpc("paper_commit", {"p": to_db_payload(out, dep.id, expected_last, dep.status, dep.halted)}).execute()
                    expected_last = out.session
                    if out.status_change:
                        dep.status = out.status_change["status"]
                    s = summarise(d["name"], out)
                    summaries.setdefault((d["owner"], out.session), []).append(s["text"])
                    summary_data.setdefault((d["owner"], out.session), []).append({"deployment_id": d["id"], **s})
                    report["sessions"] += 1
                if outs:
                    log.info("paper: %s processed %s → %s", d["name"], outs[0].session, outs[-1].session)
            except cycle.CycleError as e:
                report["errors"].append(f"{d['name']}: {e}")
                self._event_once(d["owner"], d["id"], expected, "data_incomplete", "alert", f"Cycle skipped: {e}")
                log.warning("paper: %s: %s", d["name"], e)
            except Exception as e:
                report["errors"].append(f"{d['name']}: {e}")
                log.error("paper: %s failed: %s\n%s", d["name"], e, traceback.format_exc())
        for (owner, session), lines in summaries.items():
            self.db.table("paper_summaries").upsert({
                "owner": owner, "session_date": session, "summary": "\n".join(lines),
                "data": clean({"deployments": summary_data[(owner, session)]}),
            }, on_conflict="owner,session_date").execute()
        self.notify()
        return report

    # ------------------------------------------------------------------ events and alerts

    def _event(self, owner, dep_id, session, kind, severity, message, data=None) -> None:
        self.db.table("risk_events").insert(clean({
            "owner": owner, "deployment_id": dep_id, "session_date": session.isoformat() if isinstance(session, date) else session,
            "kind": kind, "severity": severity, "message": message, "data": data or {}, "actor": "worker"})).execute()

    def _event_once(self, owner, dep_id, session: date, kind, severity, message) -> None:
        q = self.db.table("risk_events").select("id").eq("owner", owner).eq("kind", kind).eq("session_date", session.isoformat())
        q = q.eq("deployment_id", dep_id) if dep_id else q.is_("deployment_id", "null")
        if not q.limit(1).execute().data:
            self._event(owner, dep_id, session, kind, severity, message)

    def notify(self) -> int:
        """Email new alerts to their owner, if SMTP is configured (see .env.example). Otherwise in-app only."""
        host = os.getenv("SMTP_HOST")
        if not host:
            return 0
        rows = self.db.table("risk_events").select("*").eq("severity", "alert").is_("notified_at", "null") \
            .order("created_at").limit(50).execute().data
        sent = 0
        for ev in rows:
            try:
                user = self.db.auth.admin.get_user_by_id(ev["owner"]).user
                msg = EmailMessage()
                msg["Subject"] = f"Veyrith paper trading alert: {ev['kind'].replace('_', ' ')}"
                msg["From"] = os.getenv("SMTP_FROM") or os.getenv("SMTP_USER")
                msg["To"] = user.email
                msg.set_content(f"{ev['message']}\n\nSession: {ev.get('session_date') or '—'}\n"
                                f"Open the Portfolio page in Veyrith for details. This is paper trading: no real orders.")
                with smtplib.SMTP(host, int(os.getenv("SMTP_PORT", "587")), timeout=20) as s:
                    s.starttls()
                    if os.getenv("SMTP_USER"):
                        s.login(os.getenv("SMTP_USER"), os.getenv("SMTP_PASSWORD", ""))
                    s.send_message(msg)
                self.db.table("risk_events").update({"notified_at": datetime.now(timezone.utc).isoformat()}).eq("id", ev["id"]).execute()
                sent += 1
            except Exception as e:
                log.warning("paper: could not email alert %s: %s", ev["id"], e)
                break
        return sent

    # ------------------------------------------------------------------ operator kill switch (service role)

    def set_halt(self, owner: Optional[str], halted: bool, reason: str) -> List[str]:
        """Halt or release one owner, or every owner with a running deployment (owner=None)."""
        if owner:
            owners = [owner]
        else:
            owners = sorted({d["owner"] for d in self.db.table("deployments").select("owner").in_("status", list(RUNNING)).execute().data})
        for o in owners:
            self.db.table("system_state").upsert({"owner": o, "halted": halted, "reason": reason, "set_by": "operator (CLI)",
                                                  "set_at": datetime.now(timezone.utc).isoformat()}, on_conflict="owner").execute()
            self._event(o, None, None, "kill_switch_on" if halted else "kill_switch_off", "alert" if halted else "info",
                        f"Kill switch {'ON' if halted else 'off'} (operator): {reason}")
        return owners
