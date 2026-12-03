"""News fetchers: publisher RSS feeds and per-company Google News RSS.

Only headline, link, source and time are kept, never article text. Exchange
announcement endpoints (BSE/NSE) refuse automated clients, so they are not used;
licensed filings arrive with the broker integration (M5).
"""
from __future__ import annotations

import html
import logging
import re
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Dict, List, Optional

log = logging.getLogger(__name__)

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"

PUBLISHER_FEEDS = {
    "Economic Times": "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
    "Moneycontrol": "https://www.moneycontrol.com/rss/marketreports.xml",
    "Livemint": "https://www.livemint.com/rss/markets",
    # Business Standard returns 403 to automated clients; not used.
}

# Headlines that are stock-quote pages or listicles, not news.
NOISE = re.compile(
    r"share price|stock price|live nse|stock quote|price today|price chart|fundamentals & ratios|"
    r"stocks? to (buy|watch)|top (gainers|losers)|stock market today|market live|live updates|"
    r"technical analysis.*nse|candlestick|stock forecast|analyst predictions|seasonal returns|"
    r"images \(|photo gallery|interior, exterior|price, mileage|mileage & features|"
    r"\brrb ntpc\b|admit card|answer key|exam date|\bexams?\b.*\blecture\b|\blecture\b|apprentice recruitment|recruitment 20\d\d",
    re.IGNORECASE,
)


def _get(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml, application/xml, text/xml"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _parse_date(s: Optional[str]) -> Optional[datetime]:
    if not s:
        return None
    try:
        d = parsedate_to_datetime(s.strip())
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _clean(t: str) -> str:
    t = html.unescape(re.sub(r"<[^>]+>", "", t or "")).strip()
    return re.sub(r"\s+", " ", t)


def parse_rss(data: bytes, default_source: str) -> List[Dict]:
    out = []
    root = ET.fromstring(data)
    for it in root.iter("item"):
        title = _clean(it.findtext("title") or "")
        link = (it.findtext("link") or "").strip()
        pub = _parse_date(it.findtext("pubDate"))
        src_el = it.find("source")
        source = _clean(src_el.text) if src_el is not None and src_el.text else default_source
        if not title or not link or not pub:
            continue
        # Google News appends " - Publisher" to titles
        if default_source == "Google News" and title.endswith(f" - {source}"):
            title = title[: -len(source) - 3].strip()
        out.append({"title": title, "url": link, "source": source, "published_at": pub})
    return out


def fetch_publishers() -> Dict[str, List[Dict]]:
    res: Dict[str, List[Dict]] = {}
    for name, url in PUBLISHER_FEEDS.items():
        try:
            res[name] = parse_rss(_get(url), name)
        except Exception as e:
            log.warning("feed %s failed: %s", name, e)
            res[name] = []
    return res


def fetch_company(query: str, days: int = 2) -> List[Dict]:
    q = urllib.parse.quote(f"{query} when:{days}d")
    url = f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en"
    return parse_rss(_get(url), "Google News")


def is_noise(title: str) -> bool:
    return bool(NOISE.search(title))


def polite_sleep(seconds: float = 1.0) -> None:
    time.sleep(seconds)
