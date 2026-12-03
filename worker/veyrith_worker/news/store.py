"""Persistence for news and events.

- Local store (worker/data/news/*.json): the full history; the backtest engine and the
  local Analyst read it, and it feeds the web app's local mode (web/public/demo/news/).
- Supabase: the same items for the app in Supabase mode and the deployed Analyst.
"""
from __future__ import annotations

import json
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, Optional

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
LOCAL_DIR = ROOT / "worker" / "data" / "news"
DEMO_DIR = ROOT / "web" / "public" / "demo" / "news"
NAMESPACE = uuid.UUID("6f1c8e5e-6a43-4c1b-9a9f-3c0de1e0a001")


def item_id(url: str) -> str:
    return str(uuid.uuid5(NAMESPACE, url))


def file_key(symbol: str) -> str:
    return symbol.replace("&", "_")


class LocalStore:
    def __init__(self):
        LOCAL_DIR.mkdir(parents=True, exist_ok=True)
        self.items_path = LOCAL_DIR / "items.json"
        self.events_path = LOCAL_DIR / "events.json"
        self.items: Dict[str, Dict] = json.loads(self.items_path.read_text()) if self.items_path.exists() else {}
        self.events: List[Dict] = json.loads(self.events_path.read_text()) if self.events_path.exists() else []

    def has(self, url: str) -> bool:
        return item_id(url) in self.items

    def add(self, item: Dict) -> None:
        self.items[item["id"]] = item

    def set_events(self, events: List[Dict]) -> None:
        self.events = events

    def save(self) -> None:
        self.items_path.write_text(json.dumps(self.items, separators=(",", ":")))
        self.events_path.write_text(json.dumps(self.events, separators=(",", ":")))


MIN_SENTIMENT_CONF = 0.8  # FinBERT agreement with labels: 68% overall, 73% at >= 0.8 (docs, M3 §11)


def confident(it: Dict) -> bool:
    return it.get("sentiment_score") is not None and (it.get("sentiment_conf") or 0) >= MIN_SENTIMENT_CONF


def summaries(items: List[Dict], events: List[Dict], symbols: List[str], today: date) -> Dict[str, Dict]:
    """Per-symbol rollup used by Markets/Screener: next/last results, news counts, sentiment."""
    out = {s: {"symbol": s, "next_results": None, "last_results": None, "last_ex_dividend": None, "next_ex_dividend": None,
               "news_3d": 0, "negative_3d": 0, "sentiment_3d": None, "sentiment_7d": None} for s in symbols}
    for e in sorted(events, key=lambda e: e["date"]):
        s = out.get(e["symbol"])
        if not s:
            continue
        d = e["date"]
        if e["type"] == "results":
            if d > today.isoformat() and s["next_results"] is None:
                s["next_results"] = d
            elif d <= today.isoformat():
                s["last_results"] = d
        elif e["type"] == "ex_dividend":
            if d > today.isoformat() and s["next_ex_dividend"] is None:
                s["next_ex_dividend"] = d
            elif d <= today.isoformat():
                s["last_ex_dividend"] = d
    d3, d7 = (today - timedelta(days=3)).isoformat(), (today - timedelta(days=7)).isoformat()
    acc: Dict[str, Dict[str, list]] = {s: {"3": [], "7": []} for s in symbols}
    for it in items:
        for m in it["symbols"]:
            s = m["symbol"]
            if s not in out or m["confidence"] < 0.8:
                continue
            if it["session_date"] >= d7 and confident(it):
                acc[s]["7"].append(it["sentiment_score"])
            if it["session_date"] >= d3:
                out[s]["news_3d"] += 1
                if confident(it) and it.get("sentiment_label") == "negative":
                    out[s]["negative_3d"] += 1
                if confident(it):
                    acc[s]["3"].append(it["sentiment_score"])
    for s in symbols:
        for k, key in (("3", "sentiment_3d"), ("7", "sentiment_7d")):
            v = acc[s][k]
            out[s][key] = round(sum(v) / len(v), 3) if v else None
    return out


def write_demo(store: LocalStore, symbols: List[str], today: date, per_symbol: int = 150) -> None:
    """Files the web app (local mode) and the local Analyst read."""
    DEMO_DIR.mkdir(parents=True, exist_ok=True)
    items = sorted(store.items.values(), key=lambda i: i["published_at"], reverse=True)
    def public(i: Dict) -> Dict:
        d = {k: i.get(k) for k in ("id", "title", "url", "source", "published_at", "session_date", "category", "symbols")}
        # Only confident sentiment is exposed to the app and the Analyst.
        d["sentiment_score"] = i["sentiment_score"] if confident(i) else None
        d["sentiment_label"] = i["sentiment_label"] if confident(i) else None
        return d
    by_sym: Dict[str, List[Dict]] = {s: [] for s in symbols}
    for it in items:
        for m in it["symbols"]:
            if m["symbol"] in by_sym and len(by_sym[m["symbol"]]) < per_symbol:
                by_sym[m["symbol"]].append(public(it))
    ev_by_sym: Dict[str, List[Dict]] = {s: [] for s in symbols}
    for e in store.events:
        if e["symbol"] in ev_by_sym:
            ev_by_sym[e["symbol"]].append(e)
    for s in symbols:
        doc = {"symbol": s, "items": by_sym[s], "events": sorted(ev_by_sym[s], key=lambda e: e["date"])}
        (DEMO_DIR / f"{file_key(s)}.json").write_text(json.dumps(doc, separators=(",", ":")))
    (DEMO_DIR / "latest.json").write_text(json.dumps([public(i) for i in items[:150]], separators=(",", ":")))
    summ = summaries(items, store.events, symbols, today)
    (DEMO_DIR / "summary.json").write_text(json.dumps(list(summ.values()), separators=(",", ":")))


class SupabaseNews:
    BATCH = 500

    def __init__(self, url: str, key: str):
        from supabase import create_client
        self.db = create_client(url, key)

    def _chunks(self, rows):
        for i in range(0, len(rows), self.BATCH):
            yield rows[i:i + self.BATCH]

    def save_items(self, items: List[Dict]) -> None:
        rows = [{
            "id": i["id"], "url": i["url"], "title": i["title"], "source": i["source"], "feed": i["feed"],
            "published_at": i["published_at"], "session_date": i["session_date"], "category": i["category"],
            "sentiment_score": i.get("sentiment_score"), "sentiment_label": i.get("sentiment_label"),
            "sentiment_conf": i.get("sentiment_conf"), "sentiment_model": i.get("sentiment_model"),
        } for i in items]
        links = [{"item_id": i["id"], "symbol": m["symbol"], "alias": m["alias"], "match_type": m["match_type"],
                  "confidence": m["confidence"]} for i in items for m in i["symbols"]]
        for c in self._chunks(rows):
            self.db.table("news_items").upsert(c, on_conflict="id").execute()
        for c in self._chunks(links):
            self.db.table("news_item_symbols").upsert(c, on_conflict="item_id,symbol").execute()

    def replace_all(self, items: List[Dict]) -> None:
        """Make Supabase match the local store exactly (used after re-tagging)."""
        keep = {i["id"] for i in items}
        existing: List[str] = []
        page = 1000  # PostgREST returns at most 1000 rows per request
        while True:
            rows = self.db.table("news_items").select("id").order("id").range(len(existing), len(existing) + page - 1).execute().data
            existing += [r["id"] for r in rows]
            if len(rows) < page:
                break
        stale = [i for i in existing if i not in keep]
        for c in self._chunks(stale):
            self.db.table("news_items").delete().in_("id", c).execute()  # links cascade
        ids = list(keep)
        for c in self._chunks(ids):
            self.db.table("news_item_symbols").delete().in_("item_id", c).execute()
        self.save_items(items)

    def save_events(self, events: List[Dict]) -> None:
        for c in self._chunks(events):
            self.db.table("corporate_events").upsert(c, on_conflict="symbol,type,date").execute()

    def save_summaries(self, summ: Dict[str, Dict]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        rows = [{**v, "updated_at": now} for v in summ.values()]
        for c in self._chunks(rows):
            self.db.table("news_summary").upsert(c, on_conflict="symbol").execute()
