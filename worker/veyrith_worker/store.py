"""Where computed results go: Supabase (production) and/or JSON files (demo mode for the web app)."""
from __future__ import annotations

import json
import logging
import math
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Dict, Iterable, List, Optional

import pandas as pd

from .indicators import INDICATOR_COLUMNS

log = logging.getLogger(__name__)


def file_key(symbol: str) -> str:
    """Filesystem/URL-safe key for a symbol (M&M -> M_M). Mirrored in web/src/lib/data.ts."""
    return symbol.replace("&", "_")


def _clean(v):
    if v is None:
        return None
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    return v


def _frame_rows(symbol: str, df: pd.DataFrame, cols: List[str], digits: int = 4) -> List[dict]:
    rows = []
    for ts, rec in zip(df.index, df[cols].itertuples(index=False)):
        row = {"symbol": symbol, "date": ts.date().isoformat()}
        for k, val in zip(cols, rec):
            if k == "volume":
                row[k] = int(val)
            else:
                row[k] = _clean(round(float(val), digits)) if val is not None and not pd.isna(val) else None
        rows.append(row)
    return rows


class JsonStore:
    """Writes the files the web app reads in demo mode (no Supabase needed)."""

    def __init__(self, out_dir: Path, history_days: int = 750):
        self.out = out_dir
        self.history_days = history_days
        (self.out / "stocks").mkdir(parents=True, exist_ok=True)
        self.overview: List[dict] = []

    def save_stock(self, inst: dict, bars: pd.DataFrame, ind: pd.DataFrame,
                   snapshot: dict, fundamentals: Optional[dict]) -> None:
        b = bars.iloc[-self.history_days:]
        i = ind.iloc[-self.history_days:]
        series = {
            "date": [d.date().isoformat() for d in b.index],
            **{k: [_clean(round(float(x), 2)) for x in b[k]] for k in ("open", "high", "low", "close")},
            "volume": [int(x) for x in b["volume"]],
            **{k: [None if pd.isna(x) else round(float(x), 3) for x in i[k]] for k in INDICATOR_COLUMNS},
        }
        if fundamentals:
            fundamentals = {k: v for k, v in fundamentals.items() if not k.startswith("_")}
        doc = {"instrument": inst, "snapshot": snapshot, "fundamentals": fundamentals, "series": series}
        (self.out / "stocks" / f"{file_key(inst['symbol'])}.json").write_text(json.dumps(doc, separators=(",", ":")))
        f = fundamentals or {}
        self.overview.append({
            **{k: inst.get(k) for k in ("symbol", "name", "sector", "exchange", "indices")},
            **{k: snapshot[k] for k in ("as_of", "last_close", "change", "change_pct", "trend", "momentum",
                                        "volatility", "volume_state", "support", "resistance", "patterns", "stats")},
            **{k: f.get(k) for k in ("market_cap", "pe", "pb", "roe", "debt_to_equity", "revenue_growth",
                                     "earnings_growth", "dividend_yield", "beta")},
        })

    def save_indices(self, quotes: List[dict]) -> None:
        (self.out / "indices.json").write_text(json.dumps(quotes))

    def finish(self, meta: dict) -> None:
        self.overview.sort(key=lambda r: r["symbol"])
        (self.out / "overview.json").write_text(json.dumps(self.overview, separators=(",", ":")))
        (self.out / "meta.json").write_text(json.dumps(meta))


class SupabaseStore:
    BATCH = 500

    def __init__(self, url: str, service_key: str):
        from supabase import create_client  # imported lazily so demo mode needs no credentials
        self.db = create_client(url, service_key)
        self.run_id: Optional[int] = None

    def _upsert(self, table: str, rows: Iterable[dict], on_conflict: str) -> None:
        rows = list(rows)
        for k in range(0, len(rows), self.BATCH):
            self.db.table(table).upsert(rows[k:k + self.BATCH], on_conflict=on_conflict).execute()

    def start_run(self, provider: str) -> None:
        res = self.db.table("ingest_runs").insert({"provider": provider}).execute()
        self.run_id = res.data[0]["id"]

    def save_instruments(self, instruments: List[dict]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        self._upsert("instruments", [{**i, "updated_at": now} for i in instruments], "symbol")

    def save_stock(self, inst: dict, bars: pd.DataFrame, ind: pd.DataFrame,
                   snapshot: dict, fundamentals: Optional[dict], provider: str,
                   since: Optional[date] = None) -> None:
        sym = inst["symbol"]
        if since is not None:
            mask = bars.index >= pd.Timestamp(since)
            bars, ind = bars[mask], ind[mask]
        self._upsert("daily_bars", _frame_rows(sym, bars, ["open", "high", "low", "close", "volume"]), "symbol,date")
        self._upsert("indicators", _frame_rows(sym, ind, INDICATOR_COLUMNS), "symbol,date")
        now = datetime.now(timezone.utc).isoformat()
        self._upsert("snapshots", [{**snapshot, "updated_at": now}], "symbol")
        if fundamentals:
            row = {k: v for k, v in fundamentals.items() if not k.startswith("_")}
            self._upsert("fundamentals", [{**row, "symbol": sym, "as_of": snapshot["as_of"],
                                           "source": provider, "updated_at": now}], "symbol")

    def save_indices(self, quotes: List[dict]) -> None:
        self._upsert("index_quotes", [{**q, "sort_order": n} for n, q in enumerate(quotes)], "symbol")

    def finish(self, ok: int, failed: List[str], status: str = "success", notes: str = "") -> None:
        if self.run_id is None:
            return
        self.db.table("ingest_runs").update({
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "symbols_ok": ok, "symbols_failed": failed, "status": status, "notes": notes,
        }).eq("id", self.run_id).execute()
