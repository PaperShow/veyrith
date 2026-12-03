"""Corporate events per stock: quarterly results dates and ex-dividend dates (history + next)."""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Dict, Iterable, List, Optional

import pandas as pd
import yfinance as yf

log = logging.getLogger(__name__)
IST = timezone(timedelta(hours=5, minutes=30))
CUTOFF = (15, 30)  # NSE close; later items belong to the next session


def session_date(ts: datetime, calendar: Optional[pd.DatetimeIndex] = None) -> date:
    """Trading session an item belongs to (IST). After 15:30 or on a non-trading day -> next session."""
    ist = ts.astimezone(IST)
    d = ist.date()
    if (ist.hour, ist.minute) >= CUTOFF:
        d += timedelta(days=1)
    if calendar is not None and len(calendar):
        first, last = calendar[0].date(), calendar[-1].date()
        if first <= d <= last:
            idx = calendar.searchsorted(pd.Timestamp(d))
            return calendar[idx].date() if idx < len(calendar) else d
    while d.weekday() >= 5:  # beyond the known calendar: skip weekends (holidays unknown)
        d += timedelta(days=1)
    return d


def fetch_events(symbols: Iterable[str], calendar: Optional[pd.DatetimeIndex] = None) -> List[Dict]:
    out: List[Dict] = []
    for sym in symbols:
        t = yf.Ticker(f"{sym}.NS")
        try:
            ed = t.get_earnings_dates(limit=60)
            if ed is not None:
                for ts in ed.index:
                    ts = ts.to_pydatetime()
                    if ts.tzinfo is None:
                        ts = ts.replace(tzinfo=timezone.utc)
                    # date: the IST calendar day of the announcement (what people call "results day").
                    # session_date: the first session that can react (after 15:30 IST -> next session);
                    # backtests use this one, so they never trade on results before the market could.
                    out.append({"symbol": sym, "type": "results", "date": ts.astimezone(IST).date().isoformat(),
                                "session_date": session_date(ts, calendar).isoformat(),
                                "detail": None, "source": "yahoo"})
        except Exception as e:
            log.warning("%s: results dates unavailable (%s)", sym, e)
        try:
            for ts, amt in t.dividends.items():
                d = ts.date().isoformat()  # ex-date is itself a trading session
                out.append({"symbol": sym, "type": "ex_dividend", "date": d, "session_date": d,
                            "detail": f"₹{float(amt):g} per share", "source": "yahoo"})
            cal = t.calendar or {}
            exd = cal.get("Ex-Dividend Date")
            if isinstance(exd, date) and exd >= date.today():
                out.append({"symbol": sym, "type": "ex_dividend", "date": exd.isoformat(), "session_date": exd.isoformat(),
                            "detail": "announced", "source": "yahoo"})
        except Exception as e:
            log.warning("%s: dividends unavailable (%s)", sym, e)
    # de-duplicate (symbol, type, date)
    seen, uniq = set(), []
    for e in out:
        k = (e["symbol"], e["type"], e["date"])
        if k not in seen:
            seen.add(k)
            uniq.append(e)
    return uniq
