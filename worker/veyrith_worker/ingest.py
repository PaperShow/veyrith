"""Daily ingest: fetch EOD data -> compute indicators/patterns/snapshots -> store.

Examples
  # Demo mode: write JSON the web app can read without Supabase
  python -m veyrith_worker.ingest --target demo

  # First load into Supabase (5 years of history)
  python -m veyrith_worker.ingest --target supabase --full

  # Daily run after market close (re-computes, writes the last 10 sessions)
  python -m veyrith_worker.ingest --target supabase
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv

from . import analysis, indicators
from .providers import get_provider
from .store import JsonStore, SupabaseStore
from .universe import load_nifty50

ROOT = Path(__file__).resolve().parents[2]
DEMO_DIR = ROOT / "web" / "public" / "demo"

log = logging.getLogger("veyrith.ingest")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target", choices=["demo", "supabase", "both"], default="demo")
    ap.add_argument("--provider", default=os.getenv("VEYRITH_PROVIDER", "yfinance"))
    ap.add_argument("--years", type=int, default=5, help="history to fetch (indicators need >= 1 year)")
    ap.add_argument("--full", action="store_true", help="write all history to Supabase, not just recent sessions")
    ap.add_argument("--write-days", type=int, default=10, help="sessions to upsert on a normal (non --full) run")
    ap.add_argument("--symbols", nargs="*", help="limit to these NSE symbols")
    ap.add_argument("--skip-fundamentals", action="store_true")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "httpcore", "hpack"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    load_dotenv(ROOT / ".env")
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")

    provider = get_provider(args.provider)
    universe = load_nifty50()
    if args.symbols:
        wanted = {s.upper() for s in args.symbols}
        universe = [u for u in universe if u["symbol"] in wanted]
    log.info("universe: %d symbols via %s", len(universe), provider.name)

    demo = JsonStore(DEMO_DIR) if args.target in ("demo", "both") else None
    sb = None
    if args.target in ("supabase", "both"):
        url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            log.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.example)")
            return 2
        sb = SupabaseStore(url, key)
        sb.start_run(provider.name)

    start = date.today() - timedelta(days=365 * args.years + 30)
    bars_by_symbol = provider.get_daily_bars([u["symbol"] for u in universe], start)

    ok, failed = 0, []
    for inst in universe:
        sym = inst["symbol"]
        bars = bars_by_symbol.get(sym)
        if bars is None or len(bars) < 60:
            log.warning("%s: not enough history, skipped", sym)
            failed.append(sym)
            continue
        try:
            ind = indicators.compute(bars)
            snap = analysis.build_snapshot(sym, bars, ind)
            fund = None if args.skip_fundamentals else provider.get_fundamentals(sym)
            if fund:
                inst = {**inst, "industry": fund.get("_industry")}
            if demo:
                demo.save_stock(inst, bars, ind, snap, fund)
            if sb:
                since = None if args.full else bars.index[-args.write_days].date()
                sb.save_instruments([inst])
                sb.save_stock(inst, bars, ind, snap, fund, provider.name, since=since)
            ok += 1
            log.info("%-11s %s  close %9.2f  %-9s %-10s %d patterns",
                     sym, snap["as_of"], snap["last_close"], snap["trend"], snap["momentum"], len(snap["patterns"]))
            if not args.skip_fundamentals:
                time.sleep(0.3)  # be gentle with the free endpoint
        except Exception:
            log.exception("%s: failed", sym)
            failed.append(sym)

    quotes = provider.get_index_quotes()
    if demo:
        demo.save_indices(quotes)
        demo.finish({"generated_at": datetime.now(timezone.utc).isoformat(), "provider": provider.name,
                     "symbols": ok, "failed": failed})
    if sb:
        sb.save_indices(quotes)
        sb.finish(ok, failed, status="success" if ok else "failed")

    log.info("done: %d ok, %d failed %s", ok, len(failed), failed or "")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
