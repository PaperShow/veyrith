"""Collect news + events, tag symbols, score sentiment, store.

  python -m veyrith_worker.news                      # one run: feeds + per-company search, local files
  python -m veyrith_worker.news --target both        # also write to Supabase
  python -m veyrith_worker.news --events             # also refresh results/dividend dates (daily is enough)
  python -m veyrith_worker.news --watch --target both # keep running: every 15 min in market hours, hourly otherwise
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, Optional

from dotenv import load_dotenv

from ..universe import load_nifty50
from . import classify, events as ev, sources, symbols
from .store import LocalStore, SupabaseNews, item_id, summaries, write_demo

log = logging.getLogger("veyrith.news")
ROOT = Path(__file__).resolve().parents[3]


def _calendar():
    try:
        from ..backtest.data import load_market_data
        return load_market_data().calendar
    except Exception as e:
        log.warning("trading calendar unavailable (%s); using weekdays", e)
        return None


def collect(universe: List[Dict], company_search: bool, days: int) -> List[Dict]:
    """Raw items with symbol matches. Publisher feeds are matched by alias; per-company search
    results are attributed to the searched company (confirmed when the title names it)."""
    raw: List[Dict] = []
    for feed_name, items in sources.fetch_publishers().items():
        for it in items:
            it["feed"] = "publisher"
            it["matches"] = [{"symbol": s, "alias": a, "confidence": c, "match_type": "alias"}
                             for s, a, c in symbols.match(it["title"])]
            raw.append(it)
        log.info("feed %-17s %3d items", feed_name, len(items))
    if company_search:
        n = 0
        for u in universe:
            try:
                items = sources.fetch_company(symbols.search_query(u["symbol"], u["name"]), days)
            except Exception as e:
                log.warning("search %s failed: %s", u["symbol"], e)
                continue
            for it in items:
                it["feed"] = "search"
                found = {s: (a, c) for s, a, c in symbols.match(it["title"])}
                ms = [{"symbol": s, "alias": a, "confidence": c, "match_type": "alias"} for s, (a, c) in found.items()]
                if u["symbol"] not in found:
                    # Search hit whose headline doesn't name the company: keep, low confidence.
                    ms.append({"symbol": u["symbol"], "alias": None, "confidence": 0.5, "match_type": "search"})
                it["matches"] = ms
                raw.append(it)
                n += 1
            sources.polite_sleep(1.0)
        log.info("company search: %d items for %d companies", n, len(universe))
    return raw


def run_once(args, store: LocalStore, sb: Optional[SupabaseNews], sentiment: Optional[classify.Sentiment], calendar) -> None:
    universe = load_nifty50()
    syms = [u["symbol"] for u in universe]
    raw = collect(universe, not args.no_search, args.days)

    # De-duplicate by URL; drop quote pages; keep items that map to at least one covered stock.
    fresh: Dict[str, Dict] = {}
    dropped_noise = 0
    for it in raw:
        if sources.is_noise(it["title"]):
            dropped_noise += 1
            continue
        if not it["matches"]:
            continue
        iid = item_id(it["url"])
        if store.has(it["url"]) or iid in fresh:
            if iid in fresh:  # same URL from feed and search: merge symbol matches
                have = {m["symbol"] for m in fresh[iid]["symbols"]}
                fresh[iid]["symbols"] += [m for m in it["matches"] if m["symbol"] not in have]
            continue
        fresh[iid] = {
            "id": iid, "url": it["url"], "title": it["title"], "source": it["source"], "feed": it["feed"],
            "published_at": it["published_at"].astimezone(timezone.utc).isoformat(),
            "session_date": ev.session_date(it["published_at"], calendar).isoformat(),
            "category": classify.categorise(it["title"]),
            "symbols": it["matches"],
        }
    new = list(fresh.values())
    scores = classify.sentiment_or_none(sentiment, [i["title"] for i in new])
    for i, sc in zip(new, scores):
        if sc:
            i.update({"sentiment_score": sc["score"], "sentiment_label": sc["label"],
                      "sentiment_conf": sc["confidence"], "sentiment_model": classify.Sentiment.MODEL})
        store.add(i)
    log.info("new items: %d (dropped %d quote/listicle pages, %d already stored)", len(new), dropped_noise,
             len(raw) - len(new) - dropped_noise)

    refreshed_events = bool(args.events or not store.events)
    if refreshed_events:
        store.set_events(ev.fetch_events(syms, calendar))
        log.info("events: %d results/ex-dividend dates", len(store.events))

    store.save()
    today = date.today()
    if args.target in ("demo", "both"):
        write_demo(store, syms, today)
    if sb:
        sb.save_items(new)
        if refreshed_events or args.full_sync:
            sb.save_events(store.events)
        if args.full_sync:
            sb.save_items(list(store.items.values()))
        sb.save_summaries(summaries(list(store.items.values()), store.events, syms, today))
    log.info("stored: %d items total", len(store.items))


def remap(store: LocalStore) -> int:
    """Re-apply the current alias table and noise filter to every stored item. Returns items removed."""
    removed = 0
    for iid, it in list(store.items.items()):
        if sources.is_noise(it["title"]):
            del store.items[iid]
            removed += 1
            continue
        alias = {s: (a, c) for s, a, c in symbols.match(it["title"])}
        ms = [{"symbol": s, "alias": a, "confidence": c, "match_type": "alias"} for s, (a, c) in alias.items()]
        ms += [m for m in it["symbols"] if m["match_type"] == "search" and m["symbol"] not in alias]
        if not ms:
            del store.items[iid]
            removed += 1
            continue
        it["symbols"] = ms
    return removed


def in_market_hours() -> bool:
    now = datetime.now(ev.IST)
    return now.weekday() < 5 and 9 <= now.hour < 16


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target", choices=["demo", "supabase", "both"], default="demo")
    ap.add_argument("--events", action="store_true", help="refresh results/dividend dates")
    ap.add_argument("--no-search", action="store_true", help="publisher feeds only (skip per-company search)")
    ap.add_argument("--no-sentiment", action="store_true")
    ap.add_argument("--days", type=int, default=2, help="per-company search window")
    ap.add_argument("--watch", action="store_true")
    ap.add_argument("--full-sync", action="store_true", help="push the whole local store and events to Supabase")
    ap.add_argument("--remap", action="store_true", help="re-tag stored items after alias/noise rule changes, then exit")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "httpcore", "hpack", "urllib3", "filelock"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    load_dotenv(ROOT / ".env")

    sb = None
    if args.target in ("supabase", "both"):
        url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            log.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")
            return 2
        sb = SupabaseNews(url, key)
    store = LocalStore()
    if args.remap:
        removed = remap(store)
        store.save()
        syms = [u["symbol"] for u in load_nifty50()]
        write_demo(store, syms, date.today())
        if sb:
            sb.replace_all(list(store.items.values()))
            sb.save_summaries(summaries(list(store.items.values()), store.events, syms, date.today()))
        log.info("remapped: %d items kept, %d removed", len(store.items), removed)
        return 0
    sentiment = None if args.no_sentiment else classify.Sentiment()
    calendar = _calendar()

    if not args.watch:
        run_once(args, store, sb, sentiment, calendar)
        return 0
    last_events = None
    while True:
        args.events = last_events != date.today()
        try:
            run_once(args, store, sb, sentiment, calendar)
            last_events = date.today() if args.events else last_events
        except Exception:
            log.exception("run failed; retrying next cycle")
        wait = 15 * 60 if in_market_hours() else 60 * 60
        log.info("next run in %d min", wait // 60)
        time.sleep(wait)


if __name__ == "__main__":
    sys.exit(main())
