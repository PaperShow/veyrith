"""Long-history bars for backtesting, cached on disk once per day."""
from __future__ import annotations

import logging
import pickle
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

from ..providers import DataProvider, get_provider
from ..universe import load_nifty50
from .engine import MarketData

log = logging.getLogger(__name__)
CACHE_DIR = Path(__file__).resolve().parents[2] / "data" / "cache"


def load_market_data(years: int = 12, provider: Optional[DataProvider] = None, refresh: bool = False) -> MarketData:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / f"bt_{date.today().isoformat()}_{years}y.pkl"
    if path.exists() and not refresh:
        with path.open("rb") as f:
            return pickle.load(f)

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
    return data
