"""Backtest queue worker: claims queued runs from Supabase, executes them, writes results back.

  python -m veyrith_worker.backtest_worker            # keep polling (Ctrl+C to stop)
  python -m veyrith_worker.backtest_worker --once     # process what's queued, then exit
"""
from __future__ import annotations

import argparse
import logging
import math
import os
import socket
import sys
import time
import traceback
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
from dotenv import load_dotenv

from .backtest import runner
from .backtest.data import load_market_data
from .backtest.rules import RuleError

log = logging.getLogger("veyrith.backtest_worker")
ROOT = Path(__file__).resolve().parents[2]


def clean(o):
    """Make results JSON-safe for Postgres jsonb (no NaN/inf, no numpy scalars)."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (float, np.floating)):
        f = float(o)
        return None if math.isnan(f) or math.isinf(f) else f
    if isinstance(o, np.bool_):
        return bool(o)
    return o


class Worker:
    def __init__(self):
        from supabase import create_client
        url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            raise SystemExit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.example)")
        self.db = create_client(url, key)
        self.name = f"{socket.gethostname()}:{os.getpid()}"
        self._data = None
        self._data_day = None

    def data(self):
        if self._data is None or self._data_day != date.today():
            self._data = load_market_data()
            self._data_day = date.today()
        return self._data

    def claim(self):
        rows = self.db.rpc("claim_backtest_run", {"p_worker": self.name}).execute().data
        return rows[0] if rows else None

    def finish(self, run_id: str, **fields) -> None:
        fields["finished_at"] = datetime.now(timezone.utc).isoformat()
        self.db.table("backtest_runs").update(fields).eq("id", run_id).execute()

    def process(self, run: dict) -> None:
        t0 = time.time()
        log.info("run %s · %s", run["id"][:8], run["strategy_name"])
        try:
            results = runner.run(run["definition"], run.get("settings") or {}, self.data())
            self.finish(run["id"], status="done", results=clean(results), error=None)
            m = results["metrics"]
            log.info("  done in %.1fs · CAGR %s%% · Sharpe %s · %s trades",
                     time.time() - t0, m.get("cagr_pct"), m.get("sharpe"), m.get("trades"))
        except RuleError as e:
            self.finish(run["id"], status="failed", error=str(e))
            log.info("  invalid strategy: %s", e)
        except Exception as e:  # keep the worker alive; record the failure on the run
            log.error("  failed: %s\n%s", e, traceback.format_exc())
            self.finish(run["id"], status="failed", error=f"Internal error: {e}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--interval", type=float, default=2.0, help="seconds between polls when idle")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "httpcore", "hpack"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    load_dotenv(ROOT / ".env")

    w = Worker()
    stale = w.db.rpc("requeue_stale_backtest_runs", {}).execute().data
    if stale:
        log.info("re-queued %s stale run(s)", stale)
    w.data()  # warm the cache before the first run
    log.info("backtest worker %s ready", w.name)
    try:
        while True:
            run = w.claim()
            if run:
                w.process(run)
                continue
            if args.once:
                return 0
            time.sleep(args.interval)
    except KeyboardInterrupt:
        log.info("stopped")
        return 0


if __name__ == "__main__":
    sys.exit(main())
