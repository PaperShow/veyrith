"""Paper trading command line.

  python -m veyrith_worker.paper cycle                      # gate pending deployments, run the daily cycle
  python -m veyrith_worker.paper status                     # deployments, equity, kill switches
  python -m veyrith_worker.paper halt --reason "..."        # kill switch ON for every user with a deployment
  python -m veyrith_worker.paper halt --owner <uuid> --reason "..."
  python -m veyrith_worker.paper release --reason "..."     # kill switch off (same --owner option)
  python -m veyrith_worker.paper reconcile <deployment-id>  # replay the backtest engine over the paper period

  # Offline, no database: paper-trade a template day by day on real data, then reconcile
  python -m veyrith_worker.paper simulate --template trend_pullback --from 2026-06-01
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

from ..backtest.costs import CostModel
from ..backtest.data import load_market_data
from ..backtest.engine import MarketData
from ..backtest.templates import TEMPLATES
from ..risk.profile import RiskProfile
from ..universe import load_nifty50
from . import cycle, reconcile

ROOT = Path(__file__).resolve().parents[3]
log = logging.getLogger("veyrith.paper")


def _db():
    from supabase import create_client
    url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.example)")
    return create_client(url, key)


def _service():
    from .service import PaperService
    return PaperService(_db(), lambda refresh: load_market_data(refresh=refresh))


def _truncate(data: MarketData, upto) -> MarketData:
    return MarketData({s: f.loc[:upto] for s, f in data.frames.items()}, data.benchmark.loc[:upto],
                      data.extras, data.news_start)


def cmd_simulate(args) -> int:
    """Day-by-day paper run on real data with JSON state round trips, then replay and compare."""
    data = load_market_data()
    defn = TEMPLATES[args.template]
    sectors = {u["symbol"]: u["sector"] for u in load_nifty50(refresh=False)}
    universe = sorted(data.frames)
    cal = data.calendar
    import pandas as pd
    start = int(cal.searchsorted(pd.Timestamp(args.date_from)))
    if start >= len(cal) - 1:
        raise SystemExit("--from must be before the last session in the data")
    dep = cycle.Deployment(id="offline", definition=defn, costs=CostModel().to_dict(), capital=args.capital,
                           universe=universe, limits=RiskProfile().to_dict(), baseline={},
                           first_session=cal[start].date().isoformat())
    outs = []
    for t in range(start, len(cal)):
        ctx = cycle.Context(_truncate(data, cal[t]), defn, universe, sectors)   # only data up to that day
        for o in cycle.run(dep, ctx):
            dep.state = json.loads(json.dumps(o.state))
            dep.last_session = o.session
            if o.status_change:
                dep.status = o.status_change["status"]
            outs.append(o)
    paper_trades = [t for o in outs for t in o.trades]
    orders = [o for out in outs for o in out.orders]
    approved = {}
    for o in orders:
        if o["side"] == "buy" and o["status"] == "approved":
            approved.setdefault(o["session"], []).append((o["symbol"], o["max_qty"]))
    full = cycle.Context(data, defn, universe, sectors)
    replayed, mism = reconcile.replay(full, defn, dep.costs, dep.capital, dep.first_session, dep.last_session, approved)
    rep = reconcile.compare(paper_trades, replayed)
    buys = [o for o in orders if o["side"] == "buy"]
    print(f"{defn['name']}: {len(outs)} sessions {outs[0].session} → {outs[-1].session}")
    print(f"  equity {outs[-1].daily['equity']:,.0f} (from {args.capital:,.0f}), drawdown {outs[-1].daily['drawdown_pct']}%")
    print(f"  orders: {len(buys)} buy decisions ({sum(o['status'] == 'approved' for o in buys)} approved, "
          f"{sum(o['status'] == 'rejected' for o in buys)} rejected, {sum(bool(o['max_qty']) for o in buys)} resized); "
          f"{len(paper_trades)} closed trades, {len(outs[-1].positions)} open")
    rejected = {}
    for o in buys:
        if o["status"] == "rejected":
            failed = [c["check"] for c in o["checks"] if not c.get("ok")]
            k = failed[-1] if failed else "other"
            rejected[k] = rejected.get(k, 0) + 1
    for k, v in sorted(rejected.items(), key=lambda x: -x[1]):
        print(f"    rejected by {k}: {v}")
    events = [e for o in outs for e in o.events if e["kind"] != "order_rejected"]
    for e in events:
        print(f"  event {e['session']} {e['severity']}: {e['message']}")
    print(f"  reconciliation: {rep['matched']}/{rep['paper_trades']} trades match the replay exactly"
          f"{'' if rep['exact'] else ' — DIFFERENCES: ' + json.dumps({k: rep[k] for k in ('only_paper', 'only_replay', 'price_differences')})}")
    if mism:
        print("  signal mismatches:", mism[:5])
    return 0 if rep["exact"] and not mism else 1


def cmd_reconcile(args) -> int:
    db = _db()
    d = db.table("deployments").select("*").eq("id", args.deployment).single().execute().data
    if not d.get("last_session"):
        print("Nothing processed yet.")
        return 0
    orders = db.table("orders").select("id,session_date,symbol,side,status,max_qty").eq("deployment_id", d["id"]).execute().data
    trades = db.table("paper_trades").select("*").eq("deployment_id", d["id"]).order("id").execute().data
    for t in trades:
        t["hold"] = t["hold_days"]
    data = load_market_data()
    ctx = cycle.Context(data, d["definition"], d["universe"], {u["symbol"]: u["sector"] for u in load_nifty50(refresh=False)})
    replayed, mism = reconcile.replay(ctx, d["definition"], d["costs"], float(d["capital"]), d["first_session"],
                                      d["last_session"], reconcile.approved_from_orders(orders))
    rep = reconcile.compare(trades, replayed)
    rep["signal_mismatches"] = mism
    print(json.dumps(rep, indent=2))
    return 1 if rep["drift"] or mism else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("cycle")
    sub.add_parser("status")
    for name in ("halt", "release"):
        sp = sub.add_parser(name)
        sp.add_argument("--owner")
        sp.add_argument("--reason", required=True)
    sp = sub.add_parser("reconcile")
    sp.add_argument("deployment")
    sp = sub.add_parser("simulate")
    sp.add_argument("--template", choices=sorted(TEMPLATES), default="trend_pullback")
    sp.add_argument("--from", dest="date_from", required=True)
    sp.add_argument("--capital", type=float, default=1_000_000)
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "httpcore", "hpack", "yfinance"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    load_dotenv(ROOT / ".env")

    if args.cmd == "simulate":
        return cmd_simulate(args)
    if args.cmd == "reconcile":
        return cmd_reconcile(args)
    svc = _service()
    if args.cmd == "cycle":
        now = datetime.now(timezone.utc)
        n = svc.evaluate_pending(now)
        if n:
            print(f"gate: evaluated {n} pending deployment(s)")
        print(json.dumps(svc.run_cycle(now), indent=2))
        return 0
    if args.cmd in ("halt", "release"):
        owners = svc.set_halt(args.owner, args.cmd == "halt", args.reason)
        print(f"kill switch {'ON' if args.cmd == 'halt' else 'off'} for {len(owners)} user(s)")
        return 0
    if args.cmd == "status":
        rows = svc.db.table("deployment_overview").select("*").order("created_at").execute().data
        halts = {r["owner"]: r for r in svc.db.table("system_state").select("*").execute().data}
        for r in rows:
            h = halts.get(r["owner"]) or {}
            print(f"{r['id'][:8]}  {r['status']:<8} {r['name'][:30]:<30} equity {r.get('equity') or r['capital']:>14,.0f}"
                  f"  dd {r.get('drawdown_pct') or 0:6.2f}%  last {r.get('last_session') or '—'}"
                  f"{'  [KILL SWITCH ON]' if h.get('halted') else ''}")
        if not rows:
            print("no deployments")
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
