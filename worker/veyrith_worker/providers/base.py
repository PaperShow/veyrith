"""The data-provider contract.

Everything downstream (indicators, patterns, storage, the app) depends only on this
interface. To switch to a broker feed (Kite Connect, Upstox) later, add a new class
implementing these methods and register it in providers/__init__.py — nothing else changes.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import date
from typing import Dict, List, Optional

import pandas as pd

# Columns every provider must return from get_daily_bars, indexed by a DatetimeIndex (IST trading date).
# Prices must be adjusted for splits/bonuses/dividends so indicators are continuous.
BAR_COLUMNS = ["open", "high", "low", "close", "volume"]


class DataProvider(ABC):
    name: str = "base"

    @abstractmethod
    def get_daily_bars(self, symbols: List[str], start: date, end: Optional[date] = None) -> Dict[str, pd.DataFrame]:
        """Return {NSE symbol: DataFrame[BAR_COLUMNS]} of adjusted daily bars. Missing symbols are omitted."""

    @abstractmethod
    def get_fundamentals(self, symbol: str) -> Optional[dict]:
        """Return a dict with keys from FUNDAMENTAL_FIELDS (values may be None), or None if unavailable."""

    @abstractmethod
    def get_index_quotes(self) -> List[dict]:
        """Return [{symbol, name, exchange, last, change, change_pct, as_of}] for headline indices."""

    @abstractmethod
    def get_benchmark_bars(self, start: date) -> pd.Series:
        """Return NIFTY 50 daily closes (DatetimeIndex). Its dates are the backtest trading calendar."""


FUNDAMENTAL_FIELDS = [
    "market_cap",       # INR
    "pe",               # trailing P/E
    "pb",               # price / book
    "roe",              # fraction, 0.12 = 12%
    "debt_to_equity",   # ratio, 0.4 = 0.4x
    "revenue_growth",   # fraction, YoY (latest quarter)
    "earnings_growth",  # fraction, YoY (latest quarter)
    "profit_margin",    # fraction
    "dividend_yield",   # fraction
    "beta",
    "book_value",
]
