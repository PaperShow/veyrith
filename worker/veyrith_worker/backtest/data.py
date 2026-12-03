"""Long-history bars for backtesting, cached on disk once per day; plus M3 events and news."""
from __future__ import annotations

import json
import logging
import pickle
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

import pandas as pd

from ..providers import DataProvider, get_provider
from ..universe import load_nifty50
from .engine import MarketData

log = logging.getLogger(__name__)
CACHE_DIR = Path(__file__).resolve().parents[2] / "data" / "cache"
NEWS_DIR = Path(__file__).resolve().parents[2] / "data" / "news"
MIN_MATCH, MIN_SENTIMENT_CONF = 0.8, 0.8


def attach_news_and_events(data: MarketData) -> MarketData:
    """Results / ex-dividend session dates and daily news aggregates per symbol (if collected)."""
    extras = defaultdict(dict)
    ev_path, items_path = NEWS_DIR / "events.json", NEWS_DIR / "items.json"
    if ev_path.exists():
        for e in json.loads(ev_path.read_text()):
            key = "results" if e["type"] == "results" else "ex_div"
            extras[e["symbol"]].setdefault(key, []).append(pd.Timestamp(e.get("session_date") or e["date"]))
    news_start = None
    if items_path.exists():
        rows = []
        for it in json.loads(items_path.read_text()).values():
            scored = it.get("sentiment_score") is not None and (it.get("sentiment_conf") or 0) >= MIN_SENTIMENT_CONF
            for m in it["symbols"]:
                if m["confidence"] >= MIN_MATCH:
                    rows.append((m["symbol"], pd.Timestamp(it["session_date"]), it["sentiment_score"] if scored else 0.0, int(scored)))
        if rows:
            df = pd.DataFrame(rows, columns=["symbol", "date", "score", "scored"])
            # Collection effectively starts when per-company search began (it fetches a few days back).
            news_start = df["date"].min()
            for sym, g in df.groupby("symbol"):
                daily = g.groupby("date").agg(score_sum=("score", "sum"), scored=("scored", "sum"), count=("score", "size"))
                extras[sym]["news"] = daily
    for sym in extras:
        extras[sym]["news_start"] = news_start
    data.extras = dict(extras)
    data.news_start = news_start
    return data


def load_market_data(years: int = 12, provider: Optional[DataProvider] = None, refresh: bool = False) -> MarketData:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / f"bt_{date.today().isoformat()}_{years}y.pkl"
    if path.exists() and not refresh:
        with path.open("rb") as f:
            return attach_news_and_events(pickle.load(f))

    provider = provider or get_provider("yfinance")
    start = date.today() - timedelta(days=int(365.25 * years))
    symbols = [u["symbol"] for u in load_nifty50()]
    log.info("fetching %d years of bars for %d symbols via %s", years, len(symbols), provider.name)
    frames = provider.get_daily_bars(symbols, start)
    bench = provider.get_benchmark_bars(start)
    data = MarketData(frames, bench)
    with path.open("wb") as f:
        pickle.dump(data, f)
    for old in CACHE_DIR.glob("bt_*.pkl"):
        if old != path:
            old.unlink()
    return attach_news_and_events(data)
