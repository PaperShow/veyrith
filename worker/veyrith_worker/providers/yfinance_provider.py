"""Free end-of-day provider backed by Yahoo Finance (`yfinance`).

Good enough for research and prototyping. It is unofficial and not licensed for
redistribution, so swap it for a licensed feed before opening the app to a wider audience.
"""
from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional

import pandas as pd
import yfinance as yf

from .base import BAR_COLUMNS, DataProvider

log = logging.getLogger(__name__)

INDICES = [
    ("^NSEI", "NIFTY 50", "NSE"),
    ("^NSEBANK", "BANK NIFTY", "NSE"),
    ("^BSESN", "SENSEX", "BSE"),
    ("^CNXIT", "NIFTY IT", "NSE"),
    ("^INDIAVIX", "INDIA VIX", "NSE"),
]


IST = timezone(timedelta(hours=5, minutes=30))


def _drop_live_bar(df: pd.DataFrame) -> pd.DataFrame:
    """During market hours Yahoo returns today's still-forming bar; EOD logic must not see it."""
    now = datetime.now(IST)
    if len(df) and df.index[-1].date() == now.date() and (now.hour, now.minute) < (15, 45):
        return df.iloc[:-1]
    return df


def _yf_symbol(nse_symbol: str) -> str:
    return f"{nse_symbol}.NS"


def _num(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


class YFinanceProvider(DataProvider):
    name = "yfinance"

    def get_daily_bars(self, symbols: List[str], start: date, end: Optional[date] = None) -> Dict[str, pd.DataFrame]:
        tickers = [_yf_symbol(s) for s in symbols]
        end = end or (date.today() + timedelta(days=1))
        raw = yf.download(
            tickers, start=start.isoformat(), end=end.isoformat(),
            auto_adjust=True, group_by="ticker", progress=False, threads=True,
        )
        out: Dict[str, pd.DataFrame] = {}
        for sym, tk in zip(symbols, tickers):
            try:
                df = raw[tk] if isinstance(raw.columns, pd.MultiIndex) else raw
            except KeyError:
                log.warning("no data for %s", sym)
                continue
            df = df.rename(columns=str.lower)[BAR_COLUMNS].dropna(subset=["close"])
            if df.empty:
                log.warning("empty series for %s", sym)
                continue
            df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
            out[sym] = _drop_live_bar(df).astype({"volume": "int64"})
        return out

    def get_fundamentals(self, symbol: str) -> Optional[dict]:
        try:
            info = yf.Ticker(_yf_symbol(symbol)).info or {}
        except Exception as e:  # network / parsing issues from an unofficial API
            log.warning("fundamentals failed for %s: %s", symbol, e)
            return None
        if not info:
            return None
        dte = _num(info.get("debtToEquity"))
        dy = _num(info.get("dividendYield"))
        return {
            "market_cap": _num(info.get("marketCap")),
            "pe": _num(info.get("trailingPE")),
            "pb": _num(info.get("priceToBook")),
            "roe": _num(info.get("returnOnEquity")),
            # Yahoo reports D/E as a percentage (36.5 => 0.365x)
            "debt_to_equity": dte / 100 if dte is not None else None,
            "revenue_growth": _num(info.get("revenueGrowth")),
            "earnings_growth": _num(info.get("earningsGrowth")),
            "profit_margin": _num(info.get("profitMargins")),
            # Recent yfinance versions report dividend yield in percent (0.45 => 0.45%)
            "dividend_yield": dy / 100 if dy is not None else None,
            "beta": _num(info.get("beta")),
            "book_value": _num(info.get("bookValue")),
            "_sector": info.get("sector"),
            "_industry": info.get("industry"),
        }

    def get_benchmark_bars(self, start: date) -> pd.Series:
        raw = yf.download("^NSEI", start=start.isoformat(), auto_adjust=True, progress=False)
        close = raw["Close"]
        if isinstance(close, pd.DataFrame):
            close = close.iloc[:, 0]
        close = close.dropna()
        close.index = pd.to_datetime(close.index).tz_localize(None).normalize()
        close = _drop_live_bar(close.to_frame()).iloc[:, 0]
        close.name = "NIFTY 50"
        return close

    def get_index_quotes(self) -> List[dict]:
        raw = yf.download([t for t, _, _ in INDICES], period="10d", auto_adjust=True,
                          group_by="ticker", progress=False, threads=True)
        quotes = []
        for tk, name, exch in INDICES:
            try:
                closes = raw[tk]["Close"].dropna()
            except KeyError:
                continue
            if len(closes) < 2:
                continue
            last, prev = float(closes.iloc[-1]), float(closes.iloc[-2])
            quotes.append({
                "symbol": tk, "name": name, "exchange": exch,
                "last": round(last, 2), "change": round(last - prev, 2),
                "change_pct": round((last / prev - 1) * 100, 2),
                "as_of": closes.index[-1].date().isoformat(),
            })
        return quotes
