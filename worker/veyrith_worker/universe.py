"""Instrument universe. Starts with the Nifty 50, using NSE's official constituents file."""
from __future__ import annotations

import csv
import io
import logging
import urllib.request
from pathlib import Path
from typing import List

log = logging.getLogger(__name__)

NIFTY50_URL = "https://archives.nseindia.com/content/indices/ind_nifty50list.csv"
FALLBACK = Path(__file__).resolve().parent.parent / "data" / "nifty50.csv"


def _parse(text: str) -> List[dict]:
    rows = []
    for r in csv.DictReader(io.StringIO(text)):
        if not r.get("Symbol"):
            continue
        rows.append({
            "symbol": r["Symbol"].strip(),
            "name": r["Company Name"].strip(),
            "sector": r["Industry"].strip(),
            "isin": r["ISIN Code"].strip(),
            "exchange": "NSE",
            "indices": ["NIFTY 50"],
        })
    return rows


def load_nifty50(refresh: bool = True) -> List[dict]:
    """Fetch the current Nifty 50 list; on failure use the last saved copy."""
    if refresh:
        try:
            req = urllib.request.Request(NIFTY50_URL, headers={"User-Agent": "Mozilla/5.0"})
            text = urllib.request.urlopen(req, timeout=20).read().decode("utf-8")
            rows = _parse(text)
            if len(rows) >= 45:
                FALLBACK.write_text(text)
                return rows
        except Exception as e:
            log.warning("could not refresh Nifty 50 list (%s); using saved copy", e)
    return _parse(FALLBACK.read_text())
